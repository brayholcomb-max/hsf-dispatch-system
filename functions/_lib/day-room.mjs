/* ROOM FOR N MORE: HOW MUCH MORE WOOD A DAY CAN STILL TAKE (schedule-capacity-1, owner 2026-10-20).
 *
 * Bray, 10/20: the SCHEDULE tab should say, for each of the next seven days, how many more deliveries could still be
 * added. This is that number, in junior-equivalents (JE), worked out from the planner's own inputs and constants and
 * nothing invented here:
 *
 *   WHO          the drivers who said YES for the day (loadInputs: the planner's roster), each with the hours they
 *                gave and whether the end is hard, and the truck HSF plans them with (buildOptInput: capacityJuniors).
 *   THEIR HOURS  from their start to their end, never past the day's latest return (daylight: dayLatestReturnMin),
 *                less the barn's start-up and shut-down. Today, never earlier than now.
 *   ONE LOAD     the barn loads reloadPositions trucks at once (the owner's barn setting, 2 since 10/24) at the planner's loading standard
 *                (loadWorkBaseMinutes + loadWorkPerJEMinutes per JE, with the reload helpers the planner assumes),
 *                then the drive out and back and the stacking (serviceMinutesByPackage.JUNIOR per JE).
 *   TRIPS        as many full loads as a driver's hours hold, plus the part-load the time left holds.
 *   THE BARN     every load passes through the one barn bay; when the bay's day is shorter than all the loading,
 *                the bay is the limit.
 *   BOOKED       the day's deliveries in JE, exactly as the planner counts them (buildOptInput stops).
 *
 *   ROOM         capacity minus booked, rounded DOWN to half a JE. Over capacity, the orders that do not fit are
 *                named: the last booked first, never one promised a time, never one already on a sent route.
 *
 * IT IS AN ESTIMATE, AND SAYS SO. It never solves routes (the staffing engine does that, and costs seconds a day). The
 * one figure the planner does not hold is how far a typical delivery is from the barn; TYPICAL_ONE_WAY_MIN stands in
 * for it, the middle of HSF's free-delivery radius (free through a 45-minute drive), until the app learns real drive
 * times (the owner's "the app must learn"). When the inputs cannot be read, the day says why in one line; it never
 * shows a number it does not have. */
import { loadInputs } from './day-inputs.mjs';
import { buildOptInput, defaultAssumptions } from './optimizer/adapter.mjs';
import { effectiveWindow } from './effective-window.mjs';

export const TYPICAL_ONE_WAY_MIN = 25;
const HALF = (x) => Math.floor(x * 2 + 1e-9) / 2;
const round1 = (x) => Math.round(x * 10) / 10;

/* "1", "2.5", "½". */
export function jeWords(x) {
  const v = HALF(Math.abs(Number(x) || 0));
  if (v === 0.5) return '½';
  return Number.isInteger(v) ? String(v) : String(v).replace('.5', '½');
}
const juniorsWords = (x) => jeWords(x) + (HALF(Math.abs(x)) <= 1 ? ' Junior' : ' Juniors');

/* The planner's loading standard for one JE at the barn: the reload crew it assumes (a load mid-morning has a
   helper; the best-case four-helper crew is day-feasibility's floor, not a day's real pace). */
export function loadMinutesPerJE(A) {
  return A.loadWorkPerJEMinutes / (1 + (Number(A.reloadHelpers) || 0) * A.loadingHelperEfficiency);
}

/** PURE. `stops` and `drivers` are buildOptInput's; `unplanned` drivers said yes and have no plannable truck.
 *  `meta` maps an order id to { created_at, sent, promised, customer_name }. `nowMin` is today's minute, or null. */
export function roomOf({ stops = [], drivers = [], unplanned = [], meta = new Map(), assumptions = defaultAssumptions(),
                         nowMin = null, oneWayMin = TYPICAL_ONE_WAY_MIN } = {}) {
  const A = assumptions;
  const bookedJe = round1(stops.reduce((n, s) => n + (Number(s.juniorEquivalent) || 0), 0));
  const base = { booked_je: bookedJe, deliveries: new Set(stops.map((s) => s.parentOrderId || s.orderId)).size,
    drivers: [], capacity_je: null, room_je: null, not_fit: [] };
  if (!drivers.length && !unplanned.length) {
    return { ...base, state: 'NO_DRIVERS', line: 'No drivers yet', attention: bookedJe > 0 };
  }
  if (!drivers.length) {
    return { ...base, state: 'UNKNOWN', attention: true,
      line: 'Room unknown: ' + (unplanned.length === 1 ? 'the driver who said yes has' : unplanned.length + ' drivers said yes; none has') +
        ' no truck size on file.' };
  }
  const perJE = loadMinutesPerJE(A);
  const serviceJE = Number(A.serviceMinutesByPackage && A.serviceMinutesByPackage.JUNIOR) || 55;
  const loadBase = Number(A.loadWorkBaseMinutes) || 0;
  const startup = Number(A.barnStartupMinutes) || 0, shutdown = Number(A.barnShutdownMinutes) || 0;
  let loads = 0, capacity = 0, barnStart = Infinity, barnEnd = -Infinity;
  for (const d of drivers) {
    const cap = Number(d.capacityJuniors) || 0;
    let start = Math.max(Number(d.availableStart) || 0, A.dayEarliestStartMin);
    if (nowMin !== null && nowMin > start) start = nowMin;
    /* NO END GIVEN IS NOT A 5 PM END (schedule-capacity-2, live 10/20): the planner's assumed ordinary day ends at 5 PM,
       which left a driver starting at 4 PM with an hour and no trips. With no end of his own, the day's latest return
       is his end; an end he gave (hard, or his own estimate) is kept, and nothing runs past the latest return. */
    const ownEnd = d.endGiven === false ? A.dayLatestReturnMin : (Number(d.availableEnd) || 0);
    const end = Math.min(ownEnd, A.dayLatestReturnMin);
    const usable = end - start - startup - shutdown;
    let je = 0, trips = 0;
    if (cap > 0 && usable > 0) {
      const trip = loadBase + cap * (perJE + serviceJE) + 2 * oneWayMin;
      trips = Math.floor(usable / trip);
      je = trips * cap;
      const left = usable - trips * trip - loadBase - 2 * oneWayMin;
      const part = left > 0 ? Math.min(cap, HALF(left / (perJE + serviceJE))) : 0;
      if (part > 0) { je += part; trips += 1; }
      barnStart = Math.min(barnStart, start + startup);
      barnEnd = Math.max(barnEnd, end - shutdown - 2 * oneWayMin - serviceJE);
    }
    loads += trips;
    capacity += je;
    base.drivers.push({ driver_id: d.driverId, capacity_juniors: cap, trips, je: HALF(je) });
  }
  /* THE ONE BAY: all the loading has to fit between the first truck in and the last load that can still get back. */
  const bay = Math.max(0, barnEnd - barnStart);
  if (Number.isFinite(bay) && loads > 0 && loads * loadBase + capacity * perJE > bay) {
    capacity = Math.max(0, (bay - loads * loadBase) / perJE);
  }
  capacity = HALF(capacity);
  const room = HALF(capacity - bookedJe);
  const over = round1(bookedJe - capacity);
  const out = { ...base, capacity_je: capacity, room_je: room > 0 ? room : 0, over_je: over > 0 ? over : 0 };
  if (over >= 0.5) {
    /* WHAT DOES NOT FIT: drop the last booked first, never a promised time or a sent stop, until the rest fits. */
    const byOrder = new Map();
    for (const s of stops) {
      const id = s.parentOrderId || s.orderId;
      byOrder.set(id, (byOrder.get(id) || 0) + (Number(s.juniorEquivalent) || 0));
    }
    const movable = [...byOrder.entries()].map(([id, je]) => ({ id, je, m: meta.get(id) || {} }))
      .filter((x) => !x.m.sent && !x.m.promised)
      .sort((a, b) => String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')));
    let left = over;
    for (const x of movable) {
      if (left <= 0.25) break;
      out.not_fit.push({ order_id: x.id, je: round1(x.je) });
      left -= x.je;
    }
    return { ...out, state: 'OVER', attention: true, line: 'Over by about ' + juniorsWords(over) };
  }
  if (room < 0.5) return { ...out, state: 'FULL', attention: false, line: 'Full' };
  return { ...out, state: 'ROOM', attention: false, line: 'Room for ' + jeWords(room) + ' more' + (room <= 1 ? ' Junior' : ' Juniors') };
}

/** One day, from the planner's own inputs. Never throws: a day that cannot be read says why. */
export async function dayRoom(db, date, { nowMin = null, sentOrderIds = new Set() } = {}) {
  let inp;
  try { inp = await loadInputs(db, date); } catch (err) {
    return { state: 'UNKNOWN', attention: true, line: 'Room unknown: the day could not be read.', booked_je: null, capacity_je: null,
      room_je: null, not_fit: [], drivers: [], error: String((err && err.message) || err).slice(0, 160) };
  }
  const { std, orders = [], planDrivers = [], trucks = [], availability = [] } = inp;
  const assumptions = defaultAssumptions(inp.assumptionOverrides);
  let opt;
  try {
    opt = buildOptInput({ orders, drivers: planDrivers, trucks, availability, standards: std,
      loadPoint: { id: 'barn', name: 'The barn' }, assumptions });
  } catch (err) {
    return { state: 'UNKNOWN', attention: true, line: 'Room unknown: the day’s orders could not be counted.', booked_je: null,
      capacity_je: null, room_je: null, not_fit: [], drivers: [], error: String((err && err.message) || err).slice(0, 160) };
  }
  const planned = new Set(opt.drivers.map((d) => d.driverId));
  /* Which drivers gave an end time of their own (the planner fills a missing one with its assumed 5 PM). */
  const rowOf = new Map((availability || []).map((a) => [a.driver_id, a]));
  const optDrivers = opt.drivers.map((d) => {
    let w = null;
    try { w = effectiveWindow(rowOf.get(d.driverId) || null); } catch { w = null; }
    /* A two-window driver's second part (schedule-calendar-1) has its own end, or none. */
    if (d.partOf) return { ...d, endGiven: !!d.availableEndIsHard };
    return { ...d, endGiven: !!(w && w.end_min !== null && w.end_min !== undefined) };
  });
  const unplanned = planDrivers.filter((d) => !planned.has(d.id));
  const meta = new Map(orders.map((o) => [o.id, { created_at: o.created_at, customer_name: o.customer_name,
    promised: !!String(o.time_commitment || '').trim(), sent: sentOrderIds.has(o.id),
    status: String(o.order_status || '').toUpperCase() }]));
  /* A DELIVERED STOP IS PART OF THE DAY (loadInputs keeps it): its wood is spent, so it counts as booked. */
  /* TODAY: what is already delivered took its time out of the hours that are gone; only what is still to go is booked. */
  const stops = nowMin === null ? opt.stops
    : opt.stops.filter((s) => (meta.get(s.parentOrderId || s.orderId) || {}).status !== 'COMPLETED');
  const room = roomOf({ stops, drivers: optDrivers, unplanned, meta, assumptions, nowMin });
  const jeByOrder = {};
  for (const s of stops) { const id = s.parentOrderId || s.orderId; jeByOrder[id] = round1((jeByOrder[id] || 0) + (Number(s.juniorEquivalent) || 0)); }
  return { ...room, je_by_order: jeByOrder };
}
