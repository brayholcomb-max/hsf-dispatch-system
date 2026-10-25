/* CAN THIS DAY EVEN BE DRIVEN, BEFORE ANYONE RUNS THE OPTIMIZER (availability-truth-1, 2026-10-08).
 *
 * The staffing engine (staffing-decision.mjs) answers "how many drivers, and who to ask" by SOLVING the
 * day, several times. That is the right answer and an expensive one. Most of the time the owner's
 * question is much simpler: "I have two drivers who said yes and eleven deliveries. Is that even
 * possible?" This is that question, answered from numbers the planner already holds and with no solve:
 *
 *   NOT ENOUGH DRIVER CAPACITY   something basic cannot be true, and the line says what is short
 *   READY TO PLAN                nothing basic is impossible; the planner can be asked
 *
 * IT IS A FLOOR, NEVER A FORECAST. Every figure here is the most generous reading the planner's own
 * constants allow (best-case loading helpers, the shortest drive, the latest barn return a soft finish
 * can slip to), so a day it calls impossible is impossible, and a day it calls ready may still turn out
 * short once routes are real. It never says "ready" about a day it has not been able to check.
 *
 * ONLY CAN_DRIVE COUNTS. The drivers are the planner's own roster for the day (loadInputs): a MAYBE is
 * shown on the contact screen and never counted here. Truck sizes are the canonical planning
 * capacities (planningCapacityOf, through buildOptInput) and nothing else. A single field count of one
 * truck's pieces is an observation, not a capacity, and is never read.
 *
 * The inputs are the planner's: buildOptInput turns the day's orders and drivers into stops
 * (junior-equivalents, service minutes, hard time promises) and drivers (truck capacity, hours), with
 * no road call and no solve. */
import { loadInputs } from './day-inputs.mjs';
import { buildOptInput, defaultAssumptions } from './optimizer/adapter.mjs';

/* Best case, from the planner's own tuned constants: nobody loads faster than the full crew of helpers
   the barn allows. */
const loadMinutesPerJE = (A) => A.loadWorkPerJEMinutes / (1 + A.loadingMaxHelpers * A.loadingHelperEfficiency);
const MIN_DRIVE_MIN = 5;                      // the shortest drive between barn and a door
const MIN_STOP_MIN = 10;                      // the least a stop can take (planner floor: present + cash + access)

const clock = (n) => {
  const h = Math.floor(n / 60) % 24, m = n % 60;
  return ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const round1 = (x) => Math.round(x * 10) / 10;

/* PURE. `stops` and `drivers` are buildOptInput's. `unplanned` are drivers who said yes and have no
   truck size HSF can plan with: they can drive, and cannot be counted as capacity. */
export function feasibilityOf({ date = null, stops = [], drivers = [], unplanned = [], assumptions = defaultAssumptions() } = {}) {
  const A = assumptions;
  const numbers = { deliveries: stops.length, junior_equivalents: round1(stops.reduce((n, s) => n + (Number(s.juniorEquivalent) || 0), 0)),
    can_drive: drivers.length + unplanned.length, trucks_ready: drivers.length, loads_needed: 0, loads_available: 0,
    minutes_needed: 0, minutes_available: 0 };
  if (!stops.length) {
    return { date, state: 'NO_DELIVERIES', label: 'NO DELIVERIES', line: 'Nothing is booked for this day.', short: [], numbers, unplanned };
  }
  const short = [];
  const bookedWords = plural(stops.length, 'delivery', 'deliveries') + ' booked';

  /* 1. NOBODY. */
  if (!drivers.length) {
    short.push({ kind: unplanned.length ? 'NO_TRUCK' : 'NO_DRIVER',
      says: unplanned.length
        ? plural(unplanned.length, 'driver says', 'drivers say') + ' they can drive, but none has a truck size HSF can plan with. ' + bookedWords + '.'
        : 'Nobody has said they can drive yet. ' + bookedWords + '.' });
  } else {
    const perJE = loadMinutesPerJE(A);
    const dayMin = (d) => {
      const end = d.availableEndIsHard ? d.availableEnd : Math.max(d.availableEnd, A.dayLatestReturnMin);
      return Math.max(0, end - d.availableStart);
    };
    numbers.minutes_available = drivers.reduce((n, d) => n + dayMin(d), 0);

    /* 2. THE WOOD: truckloads the day needs, against the trips the drivers' hours can hold. */
    const maxCap = Math.max(...drivers.map((d) => Number(d.capacityJuniors) || 0));
    const totalJE = stops.reduce((n, s) => n + (Number(s.juniorEquivalent) || 0), 0);
    numbers.loads_needed = maxCap > 0 ? Math.ceil(totalJE / maxCap - 1e-9) : 0;
    numbers.loads_available = drivers.reduce((n, d) => {
      const cap = Number(d.capacityJuniors) || 0;
      const trip = A.loadWorkBaseMinutes + cap * perJE + MIN_STOP_MIN + 2 * MIN_DRIVE_MIN;
      const usable = dayMin(d) - A.barnStartupMinutes - A.barnShutdownMinutes;
      return n + (usable > 0 && trip > 0 ? Math.floor(usable / trip) : 0);
    }, 0);
    if (numbers.loads_needed > numbers.loads_available) {
      short.push({ kind: 'LOADS',
        says: 'The wood needs at least ' + plural(numbers.loads_needed, 'truckload', 'truckloads') + ' (' + numbers.junior_equivalents +
          (numbers.junior_equivalents === 1 ? ' junior-equivalent' : ' junior-equivalents') + '), and the ' +
          (drivers.length === 1 ? 'driver who can drive has' : drivers.length + ' drivers who can drive have') + ' room for about ' +
          numbers.loads_available + ' in their hours.' });
    }

    /* 3. THE HOURS: the least time the stops and the loading can take, against the hours given. */
    numbers.minutes_needed = Math.round(stops.reduce((n, s) => n + (Number(s.serviceMinutes) || MIN_STOP_MIN) + 2 * MIN_DRIVE_MIN, 0) +
      numbers.loads_needed * A.loadWorkBaseMinutes + totalJE * perJE);
    if (numbers.minutes_needed > numbers.minutes_available) {
      short.push({ kind: 'HOURS',
        says: 'The deliveries need at least ' + round1(numbers.minutes_needed / 60) + ' hours of driving and loading, and the ' +
          (drivers.length === 1 ? 'driver who can drive gives ' : drivers.length + ' drivers who can drive give ') + round1(numbers.minutes_available / 60) + '.' });
    }

    /* 4. THE PROMISES: a delivery a customer was promised between two times, with nobody there then. */
    for (const s of stops) {
      const ivs = (s.hardIntervals && s.hardIntervals.length) ? s.hardIntervals : (s.hardStart !== null && s.hardStart !== undefined
        && s.hardEnd !== null && s.hardEnd !== undefined ? [{ start: s.hardStart, end: s.hardEnd }] : []);
      if (!ivs.length) continue;
      const service = Number(s.serviceMinutes) || MIN_STOP_MIN;
      let earliest = Infinity, anyFits = false;
      for (const d of drivers) {
        const driverEnd = d.availableEndIsHard ? d.availableEnd : Math.max(d.availableEnd, A.dayLatestReturnMin);
        const ea = d.availableStart + A.barnStartupMinutes + A.loadWorkBaseMinutes + (Number(s.juniorEquivalent) || 0) * perJE + MIN_DRIVE_MIN;
        earliest = Math.min(earliest, ea);
        for (const iv of ivs) {
          const t = Math.max(ea, iv.start);
          if (t + service <= iv.end && t + service <= driverEnd) { anyFits = true; break; }
        }
        if (anyFits) break;
      }
      if (!anyFits) {
        const span = ivs.map((iv) => clock(iv.start) + ' to ' + clock(iv.end)).join(' or ');
        const lastEnd = Math.max(...ivs.map((iv) => iv.end));
        short.push({ kind: 'WINDOW', order_id: s.orderId || null,
          says: (s.customerName ? s.customerName + '’s delivery' : 'A delivery') + ' has to be done between ' + span + ', and ' +
            (earliest + service > lastEnd
              ? 'nobody who can drive can get there in time (the earliest anyone could arrive is ' + clock(earliest) + ').'
              : 'nobody who can drive is available then.') });
      }
    }
  }

  const ready = short.length === 0;
  return {
    date, state: ready ? 'READY_TO_PLAN' : 'NOT_ENOUGH_CAPACITY',
    label: ready ? 'READY TO PLAN' : 'NOT ENOUGH DRIVER CAPACITY',
    line: ready
      ? 'READY TO PLAN: ' + plural(stops.length, 'delivery', 'deliveries') + ', ' + plural(numbers.can_drive, 'driver', 'drivers') + ' can drive.'
      : 'NOT ENOUGH DRIVER CAPACITY: ' + short[0].says,
    short, numbers, unplanned
  };
}

/* The same answer for a real day: the planner's own inputs, no road call, no solve. */
export async function dayFeasibility(db, date, { inputs = null } = {}) {
  const inp = inputs || await loadInputs(db, date);
  const { std, orders, planDrivers, trucks, availability, plannability = [] } = inp;
  if (!orders || !orders.length) return feasibilityOf({ date });
  const assumptions = defaultAssumptions(inp.assumptionOverrides);
  const opt = buildOptInput({ orders, drivers: planDrivers, trucks, availability, standards: std,
    loadPoint: { id: 'barn', name: 'The barn' }, assumptions });
  const planned = new Set(opt.drivers.map((d) => d.driverId));
  const unplanned = planDrivers.filter((d) => !planned.has(d.id)).map((d) => {
    const p = plannability.find((x) => x.driver_id === String(d.id));
    return { driver_id: d.id, name: d.display_name, reason: p ? p.kind : 'NO_TRUCK' };
  });
  return feasibilityOf({ date, stops: opt.stops, drivers: opt.drivers, unplanned, assumptions });
}
