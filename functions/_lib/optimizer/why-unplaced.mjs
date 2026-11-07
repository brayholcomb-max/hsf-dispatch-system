/* WHY A CUSTOMER WAS LEFT OUT, AND WHAT WOULD PUT THEM IN (logistics-next-1, production Sun 2026-11-01).
 *
 * Every customer the 11/1 plan left out said the same thing: "Promised a time and told about it". That is the
 * customer's PRIORITY (priority.mjs: why HSF protects them), not why they did not fit, and it gave the owner
 * nothing to act on. He then moved driver ends by hand until the day fit.
 *
 * This asks the plan itself. For each customer left out, the final day is tried with them added in every slot
 * of every driver (every trip, every position, a new trip from the barn), and each try is scored by the same
 * evaluator the plan was chosen with. When no slot works, the same tries are repeated with ONE limit lifted at
 * a time, so the answer is the real binding limit and the smallest change that removes it:
 *
 *   DRIVER_LIMIT     a driver's stated end:          "Fits if Milo can work until 6:15 PM."
 *   BARN_RETURN      the owner's barn return (7 PM): "Fits if trucks may be back at the barn by 7:20 PM."
 *   CUSTOMER_WINDOW  the customer's promised window: "Fits if <customer> accepts about 6:20 PM."
 *   TRUCK            no truck driving that day carries it in one trip.
 *   NOT_WORTH_IT     it fits, but costs more driver pay than it brings in (a short day only).
 *   NO_ROUTE         nothing tried here puts them on a route.
 *
 * It never changes the plan and never relaxes anything for real: a lifted limit is a QUESTION for a person (the
 * owner's hard rule 10/30: a driver's stated end is never exceeded by an approved plan). Pure and deterministic,
 * a few hundred days scored per customer left out against the ~200k a solve spends. */
import { evaluate } from './vendor/optimizer/evaluate.ts';
import { cloneSolution, newLoad } from './vendor/optimizer/model.ts';

export const WHY = Object.freeze({
  DRIVER_LIMIT: 'DRIVER_LIMIT', BARN_RETURN: 'BARN_RETURN', CUSTOMER_WINDOW: 'CUSTOMER_WINDOW',
  TRUCK: 'TRUCK', NOT_WORTH_IT: 'NOT_WORTH_IT', NO_ROUTE: 'NO_ROUTE'
});

const clock = (m) => {
  if (!Number.isFinite(m)) return null;
  const t = Math.round(m), h = Math.floor(t / 60) % 24, mm = ((t % 60) + 60) % 60;
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
/* A question asked in round numbers: up to the next 5 minutes. */
const up5 = (m) => Math.ceil(m / 5) * 5;
/* Past this, a lifted limit is not a question to ask: it is another driver or another day. */
export const TOO_BIG_MINUTES = 120;
const first = (name) => String(name || 'the driver').trim().split(/\s+/)[0];

/* Every way to add stop `u` to `sol`: into each trip at each position, or as a new trip at the barn. */
export function* insertionTries(sol, input, u, onlyDriver = null) { yield* tries(sol, input, u, onlyDriver); }
function* tries(sol, input, u, onlyDriver = null) {
  const home = (input.loadPoints || []).find((p) => p.isHomeBase) || (input.loadPoints || [])[0];
  for (let d = 0; d < input.drivers.length; d++) {
    if (onlyDriver !== null && d !== onlyDriver) continue;
    const loads = sol.driverLoads[d] || [];
    for (let li = 0; li < loads.length; li++) {
      if (loads[li].locked) continue;
      for (let pos = 0; pos <= loads[li].stops.length; pos++) {
        const t = cloneSolution(sol);
        t.driverLoads[d][li].stops.splice(pos, 0, u);
        t.unassigned = t.unassigned.filter((s) => s !== u);
        yield { d, t };
      }
    }
    if (home) {
      for (let li = 0; li <= loads.length; li++) {
        const t = cloneSolution(sol);
        t.driverLoads[d].splice(li, 0, { ...newLoad(home.id), stops: [u] });
        t.unassigned = t.unassigned.filter((s) => s !== u);
        yield { d, t };
      }
    }
  }
}

/* The input with one limit lifted, for asking "would it fit if...". Never handed to a solve. */
function lifted(input, { driver = null, barn = false, stop = null }) {
  const a = barn ? { ...input.assumptions, dayLatestReturnMin: 24 * 60 } : input.assumptions;
  const drivers = driver === null ? input.drivers
    : input.drivers.map((x, i) => (i === driver ? { ...x, availableEndIsHard: false } : x));
  const stops = stop === null ? input.stops
    : input.stops.map((s, i) => (i === stop ? { ...s, hardIntervals: null, hardStart: null, hardEnd: null } : s));
  return { ...input, assumptions: a, drivers, stops };
}

/** The reason one left-out stop did not fit, and the smallest change that would fit it. */
export function whyUnplaced(input, solution, u) {
  const stop = input.stops[u];
  if (!stop) return null;
  const who = stop.customerName || 'This customer';
  const maxCap = Math.max(0, ...input.drivers.map((d) => Number(d.capacityJuniors) || 0));
  if (!input.drivers.length) {
    return { code: WHY.NO_ROUTE, says: 'Nobody who can drive is in the plan for this day.', fix: null };
  }
  if (stop.juniorEquivalent > maxCap + 1e-9) {
    return { code: WHY.TRUCK, says: 'No truck driving this day carries ' + who + '’s order in one trip (' +
      stop.juniorEquivalent.toFixed(2) + ' Juniors; the biggest truck holds ' + maxCap.toFixed(2) + ').', fix: null };
  }
  const base = evaluate(solution, input, false);

  /* 1. It fits as the day stands: then it was left out on the money (a short day's own choice). */
  let cheapest = null;
  /* What every failed try broke, tallied: the words when no single change is enough. */
  const broke = { OWN_WINDOW: 0, OTHER_WINDOW: 0, DRIVER_END: 0, CAPACITY: 0, OTHER: 0 };
  const cleanBroke = {};
  for (const { t } of tries(solution, input, u)) {
    const e = evaluate(t, input, true);
    if (e.feasible) { if (!cheapest || e.score < cheapest.score) cheapest = e; continue; }
    /* A try that only overfills a trip says nothing (there was always a new trip to try); count what the
       tries with room on the truck broke, and capacity only when no try had room. */
    const kinds = (e.violations || []).map((v) => v.kind);
    if (kinds.some((k) => k === 'CAPACITY' || k === 'COUNT_TARGET')) { broke.CAPACITY_ONLY = (broke.CAPACITY_ONLY || 0) + 1; continue; }
    const seen = new Set();
    for (const v of e.violations || []) {
      if (v.kind === 'HARD_WINDOW') {
        if (String(v.detail || '').includes(' at ' + (stop.customerName || '\u0000') + ' ')) { broke.OWN_WINDOW++; seen.add('OWN_WINDOW'); }
        else { broke.OTHER_WINDOW++; seen.add('OTHER_WINDOW'); }
      } else if (v.kind === 'DRIVER_END' || v.kind === 'MAX_HOURS') { broke.DRIVER_END++; seen.add('DRIVER_END'); }
      else if (v.kind === 'CAPACITY' || v.kind === 'COUNT_TARGET') { broke.CAPACITY++; seen.add('CAPACITY'); }
      else { broke.OTHER++; seen.add('OTHER'); }
    }
    /* no-idle-1: what blocks a slot that keeps every OTHER customer's promise is the truer reason. */
    if (!seen.has('OTHER_WINDOW')) for (const k of seen) cleanBroke[k] = (cleanBroke[k] || 0) + 1;
  }
  if (cheapest) {
    const extra = Math.max(0, (cheapest.laborDollars || 0) - (base.laborDollars || 0));
    return { code: WHY.NOT_WORTH_IT, extra_labor_cents: Math.round(extra * 100),
      says: who + ' fits, but serving them adds about $' + extra.toFixed(0) + ' of driver pay on a day that cannot take everybody.',
      fix: null };
  }

  /* 2. One limit at a time: which change, for whom, by how much. */
  const options = [];
  for (let d = 0; d < input.drivers.length; d++) {
    const dr = input.drivers[d];
    const endIsTheLimit = dr.availableEndIsHard && Number.isFinite(dr.availableEnd) &&
      dr.availableEnd < (input.assumptions.dayLatestReturnMin ?? 19 * 60);
    if (endIsTheLimit) {
      const inp = lifted(input, { driver: d });
      for (const { t } of tries(solution, inp, u, d)) {
        const e = evaluate(t, inp, true);
        if (!e.feasible) continue;
        const sch = e.schedules.find((s) => s.driverIndex === d);
        if (!sch) continue;
        const over = sch.end - dr.availableEnd;
        if (!options.some((o) => o.kind === WHY.DRIVER_LIMIT && o.d === d && o.over <= over)) {
          options.push({ kind: WHY.DRIVER_LIMIT, d, over, until: up5(sch.end) });
        }
      }
    }
  }
  {
    const inp = lifted(input, { barn: true });
    for (const { d, t } of tries(solution, inp, u)) {
      const e = evaluate(t, inp, true);
      if (!e.feasible) continue;
      const late = Math.max(0, ...e.schedules.map((s) => s.end)) - (input.assumptions.dayLatestReturnMin ?? 19 * 60);
      if (late > 0 && !options.some((o) => o.kind === WHY.BARN_RETURN && o.over <= late)) {
        options.push({ kind: WHY.BARN_RETURN, d, over: late, until: up5((input.assumptions.dayLatestReturnMin ?? 19 * 60) + late) });
      }
    }
  }
  if (stop.hardIntervals && stop.hardIntervals.length) {
    const inp = lifted(input, { stop: u });
    for (const { d, t } of tries(solution, inp, u)) {
      const e = evaluate(t, inp, true);
      if (!e.feasible) continue;
      let at = null;
      for (const s of e.schedules) for (const l of s.loads) for (const x of l.stops) if (x.stopIndex === u) at = x;
      if (!at) continue;
      const ivs = stop.promiseIntervals || stop.hardIntervals;
      const lastEnd = Math.max(...ivs.map((iv) => iv.end)), firstStart = Math.min(...ivs.map((iv) => iv.start));
      const over = at.arrival > lastEnd ? at.arrival - lastEnd : (at.arrival < firstStart ? firstStart - at.arrival : 0);
      const o = { kind: WHY.CUSTOMER_WINDOW, d, over: over || 1, arrival: at.arrival, window: ivs };
      const cur = options.find((x) => x.kind === WHY.CUSTOMER_WINDOW);
      if (!cur) options.push(o); else if (o.over < cur.over) Object.assign(cur, o);
    }
  }
  options.sort((x, y) => (x.over - y.over) || (x.d - y.d));
  const o = options[0];
  /* A change of more than two hours is not a question anybody will say yes to: the day is full. */
  if (!o || o.over > TOO_BIG_MINUTES) {
    const win = stop.promiseIntervals || stop.hardIntervals;
    /* A narrow promise is named (it is why the day is full for them); a wide website window says nothing. */
    const wide = !win || !win.length || win.reduce((n, iv) => n + (iv.end - iv.start), 0) >= 6 * 60;
    const when = !wide ? ' inside ' + win.map((iv) => clock(iv.start) + '\u2013' + clock(iv.end)).join(', ') : '';
    const roomy = Object.entries(broke).filter(([k]) => k !== 'CAPACITY_ONLY');
    const cleanTop = Object.entries(cleanBroke).sort((x, y) => y[1] - x[1])[0] || null;
    const main = cleanTop && cleanTop[1] > 0 ? cleanTop
      : roomy.some(([, n]) => n > 0) ? roomy.sort((x, y) => y[1] - x[1])[0]
      : (broke.CAPACITY_ONLY ? ['CAPACITY', broke.CAPACITY_ONLY] : null);
    const what = !main || main[1] === 0 ? 'there is no slot for them'
      : main[0] === 'OTHER_WINDOW' ? 'every slot that reaches them' + when + ' makes another customer miss their own promised time'
      : main[0] === 'DRIVER_END' ? 'every slot that reaches them' + when + ' runs past a driver\u2019s stated end'
      : main[0] === 'OWN_WINDOW' ? 'no driver can be there' + when
      : main[0] === 'CAPACITY' ? 'every truck going their way is already full'
      : 'every slot breaks another limit of the day';
    return { code: WHY.NO_ROUTE, broke, nearest: o ? { kind: o.kind, minutes: Math.round(o.over),
        driver_name: (input.drivers[o.d] || {}).driverName || null } : null,
      says: 'The day is full for ' + who + ': ' + what + '.',
      fix: { kind: 'ANOTHER_DRIVER_OR_DAY',
        says: 'Fits with one more driver free' + (when ? when.replace(' inside', '') : ' that day') +
          ', or ' + who + ' on another time or day.' } };
  }
  const dr = input.drivers[o.d] || {};
  const name = dr.driverName || 'a driver';
  if (o.kind === WHY.DRIVER_LIMIT) {
    return { code: WHY.DRIVER_LIMIT, says: 'No driver has the time: the nearest is ' + name + ', whose day would run to ' +
        clock(dr.availableEnd + o.over) + '; he said he has to finish by ' + clock(dr.availableEnd) + '.',
      fix: { kind: 'DRIVER_LATER', driver_id: dr.partOf || dr.driverId, driver_name: name, until_min: o.until,
        until: clock(o.until), minutes: Math.round(o.over),
        says: 'Fits if ' + first(name) + ' can work until ' + clock(o.until) + ' (ask him; never planned without his yes).' } };
  }
  if (o.kind === WHY.BARN_RETURN) {
    return { code: WHY.BARN_RETURN, says: 'Every route that could take ' + who + ' is back at the barn after ' +
        clock(input.assumptions.dayLatestReturnMin ?? 19 * 60) + '.',
      fix: { kind: 'BARN_LATER', until_min: o.until, until: clock(o.until), minutes: Math.round(o.over),
        says: 'Fits if trucks may be back at the barn by ' + clock(o.until) + ' (the barn setting).' } };
  }
  const win = o.window.map((iv) => clock(iv.start) + '–' + clock(iv.end)).join(', ');
  const late = o.arrival > Math.max(...o.window.map((iv) => iv.end));
  const from = Math.floor(o.arrival / 15) * 15, to = from + 90;
  return { code: WHY.CUSTOMER_WINDOW,
    says: 'No driver can reach ' + who + ' inside their window (' + win + '): the soonest is about ' + clock(o.arrival) + '.',
    fix: { kind: late ? 'CUSTOMER_LATER' : 'CUSTOMER_EARLIER', driver_id: dr.partOf || dr.driverId, driver_name: name,
      arrival_min: Math.round(o.arrival), arrival: clock(o.arrival), minutes: Math.round(o.over),
      says: 'Fits if ' + who + ' accepts ' + clock(from) + '–' + clock(to) + ' (ask them' +
        (late ? '; it may be getting dark' : '') + ').' } };
}

/** Every left-out stop of a solution, by stop index. A split order is asked once, by its first portion. */
export function whyUnplacedAll(input, solution) {
  const out = new Map();
  for (const u of solution.unassigned || []) {
    const st = input.stops[u];
    if (!st) continue;
    const id = st.parentOrderId || st.orderId;
    if (out.has(id)) continue;
    try { out.set(id, whyUnplaced(input, solution, u)); } catch { out.set(id, null); }
  }
  return out;
}

/* WHY A "WHO DELIVERS IT" PIN WAS NOT KEPT (no-idle-1, owner 2026-11-07: give a clear reason when route-pins refuse
 * with NOT_KEPT). The pinned day the search returned has the delivery on someone else (or on nobody), and the
 * sentence used to be "HSF could not put that delivery with that driver." This asks the day itself: the delivery is
 * tried in every slot of the pinned driver's day (each trip, each position, a new trip), each scored by the same
 * evaluator, and what those tries break is the reason, in words. Pure; never changes the plan.
 *
 * Returns { code, says } with code TRUCK | OWN_WINDOW | OTHER_WINDOW | DRIVER_END | CAPACITY | FITS | UNKNOWN. */
export function whyPinNotKept(input, solution, orderId, driverId) {
  if (!input || !solution) return null;
  const u = input.stops.findIndex((s) => s && (s.orderId === orderId || s.parentOrderId === orderId));
  if (u < 0) return null;
  const stop = input.stops[u];
  const who = stop.customerName || 'This customer';
  const ds = input.drivers.map((d, i) => (d.driverId === driverId || d.partOf === driverId ? i : -1)).filter((i) => i >= 0);
  if (!ds.length) return { code: 'DRIVER_NOT_ON_DAY', says: 'he is not driving this day' };
  const dr = input.drivers[ds[0]];
  const name = first(dr.driverName);
  const cap = Math.max(...ds.map((i) => Number(input.drivers[i].capacityJuniors) || 0));
  if (stop.juniorEquivalent > cap + 1e-9) {
    return { code: 'TRUCK', says: name + '’s truck holds ' + cap.toFixed(2) + ' Juniors and ' + who + '’s order is ' +
      stop.juniorEquivalent.toFixed(2) };
  }
  const without = cloneSolution(solution);
  for (const loads of without.driverLoads) for (const l of loads) l.stops = l.stops.filter((x) => x !== u);
  without.unassigned = [...(without.unassigned || []).filter((x) => x !== u), u];
  /* The reason is what blocks the BEST slot: a slot that keeps every other customer's promise says what stops it
     (his end, this customer's window, the truck); only when every slot breaks somebody else is that the reason. */
  const broke = { OWN_WINDOW: 0, OTHER_WINDOW: 0, DRIVER_END: 0, CAPACITY: 0 };
  const clean = { OWN_WINDOW: 0, DRIVER_END: 0, CAPACITY: 0 };
  let latestEnd = null, fits = false;
  for (const d of ds) {
    for (const { t } of tries(without, input, u, d)) {
      const e = evaluate(t, input, true);
      if (e.feasible) { fits = true; continue; }
      const kinds = new Set();
      for (const v of e.violations || []) {
        if (v.kind === 'HARD_WINDOW') {
          kinds.add(String(v.detail || '').includes(' at ' + (stop.customerName || '\u0000') + ' ') ? 'OWN_WINDOW' : 'OTHER_WINDOW');
        } else if (v.kind === 'DRIVER_END' || v.kind === 'MAX_HOURS') {
          kinds.add('DRIVER_END');
          const sch = (e.schedules || []).find((s) => s.driverIndex === d);
          if (sch && (latestEnd === null || sch.end < latestEnd)) latestEnd = sch.end;
        } else if (v.kind === 'CAPACITY' || v.kind === 'COUNT_TARGET') kinds.add('CAPACITY');
      }
      for (const k of kinds) broke[k]++;
      if (!kinds.has('OTHER_WINDOW')) for (const k of kinds) clean[k]++;
    }
  }
  if (fits) return { code: 'FITS', says: 'it fits on ' + name + '’s day but costs more than HSF’s plan; plan again to try once more' };
  const cleanTop = Object.entries(clean).sort((a, b) => b[1] - a[1])[0];
  const top = cleanTop && cleanTop[1] > 0 ? cleanTop : Object.entries(broke).sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] === 0) return { code: 'UNKNOWN', says: 'no slot on ' + name + '’s day keeps every limit' };
  const win = stop.promiseIntervals || stop.hardIntervals;
  const when = win && win.length ? win.map((iv) => clock(iv.start) + '–' + clock(iv.end)).join(' or ') : null;
  if (top[0] === 'OWN_WINDOW') return { code: 'OWN_WINDOW', says: name + ' cannot reach ' + who + (when ? ' inside ' + when : ' in their window') + ' on his day' };
  if (top[0] === 'OTHER_WINDOW') return { code: 'OTHER_WINDOW', says: 'adding ' + who + ' to ' + name + '’s day makes another of his customers miss their promised time' };
  if (top[0] === 'DRIVER_END') {
    const end = dr.availableEndIsHard && Number.isFinite(dr.availableEnd) ? clock(Math.min(dr.availableEnd, input.assumptions.dayLatestReturnMin ?? 19 * 60))
      : clock(input.assumptions.dayLatestReturnMin ?? 19 * 60);
    return { code: 'DRIVER_END', says: name + '’s day would run to about ' + (latestEnd !== null ? clock(latestEnd) : 'later') +
      ', past ' + (dr.availableEndIsHard ? 'the ' + end + ' he said he has to finish by' : 'the ' + end + ' barn return') + ' (the drive back counts)' };
  }
  return { code: 'CAPACITY', says: name + '’s truck is full on every trip that could take ' + who };
}
