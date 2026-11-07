/* REPLANNING A SATURDAY FROM WHERE THE DRIVERS ACTUALLY ARE (5.0H.57).
 *
 * WHAT WAS WRONG WITH THE OLD ANSWER, which was not wrong so much as early.
 *
 * `repair-plan.mjs` already refuses to let the solver see the past: DONE and
 * STARTED work is carried through untouched and only FUTURE work is replanned.
 * That was the right first move and it fixed the thing that mattered most.
 * What it still did was hand the future to an optimizer whose day begins at the
 * barn — so a driver standing four minutes from a new customer was costed as
 * though he were at the barn, twenty minutes away, with an empty truck. The
 * file said so honestly in a footnote ("times are estimates for drivers already
 * out"). An honest wrong number is still a wrong number, and it was quietly
 * losing HSF the best answer on every late order.
 *
 * WHY THIS IS AN INSERTION ENGINE AND NOT A RE-SOLVE.
 *
 * The realistic mid-day question is small and specific: a customer has appeared
 * (or vanished, or changed), and the rest of Saturday is already committed to
 * people who have been texted times. It is not "arrange this day"; it is "where
 * does this fit in a day that is already happening, and what does it cost".
 *
 * That question has three properties the barn-start solver does not serve well:
 *
 *   IT IS ANCHORED.        Every candidate leg starts from where a truck
 *                          actually is, and that is the whole point.
 *   IT MUST BE EXPLAINED.  "Conrad picks it up after Marsh, no reload, +18
 *                          paid minutes" is a sentence Harlan can act on.
 *                          Solver output is not.
 *   IT MUST NOT CHURN.     Re-solving the afternoon to add one stop reshuffles
 *                          customers who have already been promised times, for
 *                          no gain anybody can see.
 *
 * So this walks every legal position in every driver's remaining sequence,
 * costs each one from the real anchor with the real matrix, checks it against
 * promises and against the wood actually in the truck, and picks the cheapest
 * that survives. The optimizer remains what it is good at — arranging a whole
 * day from the barn — and is still what plans the morning.
 *
 * THE ORDER OF PROTECTION, which is lexicographic and never traded off:
 *
 *   1. DONE          delivered or cancelled; history
 *   2. STARTED       the truck is in their driveway
 *   3. EN_ROUTE      he is driving there and they have been texted a time
 *   4. PROMISES      an existing customer's stated window
 *   5. the new order, if it genuinely fits
 *   6. the cheapest way to do it
 *
 * A late order NEVER makes an existing customer late. If the only way to serve
 * somebody new is to break a promise already made, the answer is no, with the
 * name of the customer it would have cost.
 */

import { driverAnchors } from './driver-anchor.mjs';
import { switchesFor, onboardIsPromisable } from './truck-switch.mjs';
import { onboardInventory, canServeFromOnboard } from './onboard-inventory.mjs';
import { classifyWork } from './repair-plan.mjs';
import { committedPlan } from './committed-plan.mjs';
import { computeInputHash } from './day-commit.mjs';
import { loadInputs } from './day-inputs.mjs';
import { computeTravelMatrix, orderMatrixPoint, gpsPoint } from './geo-adapter.mjs';
import { homeBasePoint } from './home-base.mjs';
import { commitmentInterval, finishLimit } from './commitments.mjs';
import { planningCapacityOf } from './trucks.mjs';
import { packLoads } from './loads.mjs';
import { piecesFor } from './physical-load.mjs';
import { serviceMinutesForItems, serviceMinutesFor, defaultAssumptions, clockFromMinutes }
  from './optimizer/adapter.mjs';
import { businessDate, businessMinutes } from './business-date.mjs';
import { loadRoutePins, pinsForOrders, pinRules, arrangeByPins, insertionKeepsPins, pinsNotKept,
         pinNotKeptWords } from './route-pins.mjs';
import { referralRepairPins } from './referral-pins.mjs';
import { effectiveWindow } from './effective-window.mjs';

/* Work that a repair may rearrange. Everything else is carried through. */
const MOVEABLE = new Set(['FUTURE']);

/* A driver whose position the app cannot establish is not planned INTO from a
   position — his remaining route is left exactly as it is. Better a day that
   does not improve than a day built on a guess about where a truck is. */
function anchorUsable(a) {
  return !!(a && a.confident && Number.isFinite(a.lat) && Number.isFinite(a.lng));
}


function hhmm(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), r = m % 60;
  const ampm = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + (r ? ':' + String(r).padStart(2, '0') : '') + ampm;
}

/**
 * Plan the rest of a day that is already happening.
 *
 * Returns null when there is nothing committed. Otherwise a proposal in the
 * shape the approval accepts, plus everything a person needs to decide on it.
 */
export async function rollingRepair(db, env, date, {
  now = Date.now(), syntheticRoad = false, localTimeMinutes = null, screen = 'rolling'
} = {}) {
  const committed = await committedPlan(db, date);
  if (!committed) return null;

  const work = await classifyWork(db, date);
  const anchors = await driverAnchors(db, date, { now });
  const inventory = await onboardInventory(db, date);
  /* A DRIVER WHO SWAPPED TRUCKS WITHOUT SAYING WHERE THE WOOD WENT (5.0H.59,
     Phase 2A). Nothing already aboard may be promised to anybody until somebody
     says it came across — see functions/_lib/truck-switch.mjs. */
  const switches = await switchesFor(db, date);
  const inputs = await loadInputs(db, date);
  const { std, planDrivers, trucks, orders } = inputs;

  const assumptions = defaultAssumptions(inputs.assumptionOverrides);
  /* THE BUSINESS CLOCK, NOT UTC (owner cycle, the rolling repair clock). `minutesOfDay` read UTC hours,
     so a live 10:00 AM Georgia Saturday was judged as 2:00 PM, and every promise window (local
     minutes) was measured against a clock four or five hours fast. */
  const nowMins = localTimeMinutes === null ? businessMinutes(new Date(now)) : localTimeMinutes;
  /* On the route's own day "now" is a floor for anybody; on a future day it means nothing. */
  const liveToday = date === businessDate(new Date(now));

  const orderById = new Map(orders.map((o) => [o.id, o]));
  const truckByDriver = new Map();
  for (const t of trucks) if (t.driver_id) truckByDriver.set(t.driver_id, t);

  /* ---- EACH DRIVER'S REMAINING SEQUENCE, in the order they will drive it ---- */
  const routes = new Map();       /* driver_id → { fixed[], remaining[], anchor, inv } */
  for (const a of committed.assignments) {
    const fixed = [], remaining = [];
    for (const st of a.stops) {
      const w = work.get(st.order_id);
      const state = (w && w.state) || 'FUTURE';
      /* `sent_je` is the wood this stop was frozen with (route_stops.load_je), so a walk packs the
         loads from the same numbers the commit banded them with (rolling-reload-time-1). */
      const entry = { order_id: st.order_id, customer_name: st.customer_name, state,
                      was_sequence: st.stop_sequence, load_index: st.load_index,
                      sent_je: st.junior_equivalent === null || st.junior_equivalent === undefined
                        ? null : Number(st.junior_equivalent),
                      /* A part of an Operator split across drivers (split-order-1) keeps which part it is, so approval can
                         check it against the split. One part per driver, so its times here are its own. */
                      ...(st.visit && st.visit.split ? { visit: st.visit } : {}) };
      if (MOVEABLE.has(state)) remaining.push(entry); else fixed.push(entry);
    }
    fixed.sort((x, y) => (x.was_sequence || 0) - (y.was_sequence || 0));
    remaining.sort((x, y) => (x.was_sequence || 0) - (y.was_sequence || 0));
    routes.set(a.driver_id, {
      driver_id: a.driver_id, driver_name: a.driver_name,
      fixed, remaining,
      /* The remaining stops as they were SENT: what his sent start is read from, whatever a pin or a
         withdrawal later does to `remaining` (IN-9). */
      sent_remaining: remaining.slice(),
      /* When the sent route has him leave the barn, and the times it froze (owner cycle defect 1). */
      leaves_barn: (a.load_segments && a.load_segments[0] && a.load_segments[0].leaves_barn) || null,
      starts_at_barn: a.starts_at_barn || null,
      sent_times: new Map(a.stops.map((st) => [st.order_id,
        { arrive: st.planned_arrival_min, depart: st.planned_departure_min }])),
      anchor: anchors.get(a.driver_id) || null,
      inv: inventory.get(a.driver_id) || null,
      truck: truckByDriver.get(a.driver_id) || null
    });
  }

  /* ---- A DRIVER WHO IS NO LONGER DRIVING ----
   *
   * The most realistic Saturday disruption there is, and the first version of
   * this engine did not handle it: it built each driver's route from the
   * committed day and then only placed orders that were on NOBODY's route. A
   * withdrawn driver's customers are still on HIS route, so they were never
   * unplaced, never moved, and the day quietly kept three stops assigned to
   * somebody who had gone home.
   *
   * `planDrivers` is the set who said yes. Anybody on the committed day who is
   * not in it has withdrawn, and their FUTURE work needs a new home.
   *
   * WHAT DOES NOT MOVE: anything they already did. A delivery they made is
   * theirs, a customer they had arrived at is theirs, and a customer they were
   * driving to is a harder question the Operator answers by ringing them — none
   * of those can be undone by rearranging a plan. */
  const stillDriving = new Set(planDrivers.map((d) => d.id));
  const withdrawn = [];
  for (const [driverId, r] of routes) {
    if (stillDriving.has(driverId)) continue;
    withdrawn.push({ driver_id: driverId, driver_name: r.driver_name,
                     released: r.remaining.map((st) => st.order_id) });
    /* Their remaining customers come off, and go back into the pot below. */
    r.remaining = [];
    r.withdrawn = true;
  }

  /* ---- LYLE'S PINS (IN-9) ----
   *
   * A pin Lyle set is kept by this repair too; route-pins.mjs is the one reading of what a pin means.
   * Only moveable (FUTURE) stops are arranged; a pin on a done, started or en-route stop is kept by
   * definition. A delivery pinned to ANOTHER driver who is out today comes off this driver's remaining
   * stops and is placed on that driver's route by the insertion below; if it cannot go there, it goes
   * back exactly where it was and Lyle is told (PIN_NOT_KEPT). Nothing is ever dropped for a pin. */
  const storedPins = pinsForOrders(await loadRoutePins(db, date), orders.map((o) => o.id));
  /* A REFERRAL IS A PIN HERE TOO (route-change-notice-1): a referred order on a sent day goes with the referrer, or is
     named in pins_not_kept, never silently with someone else (referral-pins.mjs referralRepairPins). */
  const dayPins = storedPins.concat(await referralRepairPins(db, date, orders, storedPins));
  const rules = pinRules(dayPins, { assignments: committed.assignments });
  const pinTrouble = new Map();          /* order_id -> the physical reason a pin could not be kept */
  const pulled = new Map();              /* order_id -> { from, index, entry } */
  const nameOfDriver = new Map((inputs.drivers || []).map((d) => [String(d.id), d.display_name]));
  if (rules.any) {
    for (const [driverId, r] of routes) {
      if (r.withdrawn) continue;
      for (let i = r.remaining.length - 1; i >= 0; i--) {
        const st = r.remaining[i];
        const target = rules.driver.get(String(st.order_id));
        if (!target || target === String(driverId)) continue;
        const to = routes.get(target);
        if (!stillDriving.has(target)) continue;           /* judged at the end: DRIVER_NOT_ON_DAY */
        if (!to || to.withdrawn) {
          pinTrouble.set(String(st.order_id), { why: 'NO_ROUTE' });
          continue;
        }
        pulled.set(String(st.order_id), { from: driverId, index: i, entry: st });
        r.remaining.splice(i, 1);
      }
    }
  }

  /* ---- WHAT NEEDS PLACING: on the day, not on the route of anybody driving ---- */
  const onSomeRoute = new Set();
  for (const r of routes.values()) {
    for (const st of [...r.fixed, ...r.remaining]) onSomeRoute.add(st.order_id);
  }
  const unplaced = orders
    .filter((o) => !onSomeRoute.has(o.id))
    .filter((o) => !['CANCELED', 'COMPLETED'].includes(String(o.order_status || '').toUpperCase()));

  /* ---- THE ROAD, FROM WHERE THE TRUCKS ARE ---- */
  /* Anchors are matrix ORIGINS. That single fact is what makes this a repair
     from the present rather than a re-run of the morning. */
  const barn = await homeBasePoint(db);
  const points = [];
  const indexOfDriver = new Map();
  const indexOfOrder = new Map();

  /* THE BARN IS homeBasePoint() ITSELF (maps-cost-1). This read `barn.lat` / `barn.lng`, which
     homeBasePoint has never returned (it returns latitude / longitude), so the barn went to the
     road provider as its typed address while the plan sent it as its pin: two cache keys for one
     barn, and every barn leg the plan had bought was bought again here. */
  points.push(barn || { address: '' });
  /* A TRUCK IS AN ORIGIN ONLY, ON A ~100 M GRID (maps-cost-1). Only the rows OUT of a truck are
     needed (nobody drives to a truck), and a truck that has not left its ~100 m cell is the same
     point, so its rows are bought once while it is parked. */
  const truckIdx = [];
  for (const [driverId, r] of routes) {
    if (!anchorUsable(r.anchor)) continue;
    const at = gpsPoint(r.anchor.lat, r.anchor.lng);
    if (!at) continue;
    indexOfDriver.set(driverId, points.length);
    truckIdx.push(points.length);
    points.push(at);
  }
  const needed = new Set();
  for (const r of routes.values()) for (const st of r.remaining) needed.add(st.order_id);
  for (const o of unplaced) needed.add(o.id);
  for (const id of needed) {
    const o = orderById.get(id);
    if (!o) continue;
    indexOfOrder.set(id, points.length);
    /* ONE PLACE, ONE KEY (maps-cost-1): a customer is named exactly as the plan names them, the
       typed address (the pin only when there is none), so every stop-to-stop and barn leg the plan
       already bought is read from the cache instead of bought again. A house nobody has geocoded is
       still an address, never (0, 0) (rolling-reload-time-1): orderMatrixPoint says so. */
    points.push(orderMatrixPoint(o));
  }

  /* TRAFFIC AT THE HOUR THIS WILL ACTUALLY BE DRIVEN. A midday repair costed
     with the morning's road times is the same class of error as planning from
     the barn — the cache is bucketed by departure hour precisely so that this
     can be asked for honestly. */
  /* What is bought: the rows from each truck to the barn and to every stop still to come. The
     stop-to-stop and barn legs come from the plan's cache; only one nobody has bought yet (a new
     order) is bought, and only its own legs. Past the month's ceiling the repair is timed from what
     is on file, labelled ESTIMATED (geo-adapter computeTravelMatrix). */
  let matrix = null, roadBasis = 'ESTIMATED', roadNote = null;
  try {
    const road = await computeTravelMatrix(env, db, points, {
      mode: 'ROAD_NETWORK', syntheticRoad, departAt: new Date(now).toISOString(),
      originsOnly: truckIdx, screen, date
    });
    if (road && road.ok && road.matrix) { matrix = road.matrix; roadBasis = road.matrix.basis || 'ROAD'; }
    else if (road && road.fallback_matrix) { matrix = road.fallback_matrix; roadBasis = 'ESTIMATED'; roadNote = road.note || null; }
  } catch { matrix = null; }

  /* Without road data the engine still runs; it simply says its numbers are
     estimates, the same way every other part of this product does. */
  const legMinutes = (fromIdx, toIdx) => {
    if (fromIdx === null || toIdx === null || fromIdx === undefined || toIdx === undefined) return null;
    if (matrix) { try { return matrix.minutes(fromIdx, toIdx, nowMins); } catch { /* fall through */ } }
    return fromIdx === toIdx ? 0 : (fromIdx === 0 || toIdx === 0 ? 15 : 12);
  };

  const serviceOf = (o) => {
    if (!o) return 0;
    const items = Array.isArray(o.items) && o.items.length ? o.items : null;
    return (items
      ? serviceMinutesForItems(items.map((i) => ({ package: i.package, quantity: i.quantity,
          custom_pieces: i.custom_pieces })), o.service, assumptions, std)
      : serviceMinutesFor(o.package, o.service, assumptions)) || 0;
  };
  const jeOf = (o) => {
    if (!o) return 0;
    return o.items_je !== null && o.items_je !== undefined ? Number(o.items_je) : 0;
  };

  /* WHAT A CUSTOMER WAS ACTUALLY PROMISED.
   *
   * `commitmentInterval` returns `{ start, end, intervals }`, and its own
   * comments are emphatic that THE ENVELOPE IS NOT THE PROMISE: for "anytime
   * except 11-1" the envelope is 6:00-20:00 and the excluded hours sit inside
   * it, which is how a customer once got a delivery at 12:02 in the only two
   * hours they had ruled out. `intervals` is the promise. Anything that reads
   * `start`/`end` as a deadline is repeating that defect. */
  function windowsFor(orderId) {
    const o = orderById.get(orderId);
    const c = commitmentInterval(o && (o.time_commitment || o.time_window));
    if (!c || !Array.isArray(c.intervals) || !c.intervals.length) return null;
    return { intervals: c.intervals.slice().sort((a, b) => a.start - b.start), measures: c.measures,
             text: (o && (o.time_commitment || o.time_window)) || c.text || '' };
  }

  /* ---- WALK A DRIVER'S REMAINING DAY AND SAY WHEN HE REACHES EACH CUSTOMER ---- */
  /* Arriving early is not a problem, it is a wait: a driver who reaches a
     customer promised 12:00-1:00 at 11:40 sits for twenty minutes. That wait is
     paid time and it moves everything after it, which is exactly why it belongs
     in the walk rather than in a footnote. */
  /* A RELOAD IS A REAL TRIP, AND IT HAS TO BE IN THE NUMBER.
   *
   * The first version of this engine tracked `needs_reload` as a flag, used it
   * to break ties, and left it out of the minutes it reported. So a late order
   * that required driving back to the barn, loading, and driving out again was
   * costed at exactly the same "+42 paid minutes" as one served from the bed —
   * and the screen showed Harlan two identical numbers for two very different
   * afternoons. A cost model that omits the expensive part is not a cost model.
   *
   * `reloadBefore` was the index in the sequence at which the driver must call
   * at the barn first, and it was the only barn trip the walk ever knew about.
   *
   * EVERY BARN TRIP, NOT ONLY THE NEW ONE (rolling-reload-time-1, production
   * 10/17, Sunday 10/18). That fix was half of one. The walk still had no idea
   * that a sent route is LOADS: Warrick's LOAD 1 back at 2:57, LOAD 2 out at 3:36.
   * It drove straight from the last customer of one load to the first of the
   * next, twelve nominal minutes, no barn, no loading. And the times the
   * proposal SENDS (timesFor, below) walked the final order with no reload at
   * all, not even the one the insertion was costed with. So one new 70-piece
   * order on an approved day produced a new LOAD 1 at 12:02, the next customer
   * (a different load, a barn 31 minutes away, 39 minutes of loading) at 12:39,
   * every gap twelve minutes, and Warrick finishing at 6:31, two minutes EARLIER
   * than before he was given a whole extra barn trip.
   *
   * THE RULE NOW: a walk drives the loads the commit will freeze. The stops whose
   * wood is not already on the truck are packed by packLoads, the same function
   * day-commit bands an approved route with, so what is timed here and what the
   * driver is handed are the same loads; every load after the first is a drive
   * back to the barn, the loading, a wait for the barn when another truck got
   * there first (as many trucks load at once as the barn has positions: the optimizer's reloadPositions, the owner's barn setting, 2 since 10/24), and
   * the drive out. The first load is already inside the sent barn departure, and
   * a heavier first load leaves later by its extra loading, never earlier. */
  const loadWorkFor = (je) => assumptions.loadWorkBaseMinutes + assumptions.loadWorkPerJEMinutes * je;
  /* The load that has left the barn, when one has: its stops (and any earlier load's stops still on
     the route) are in the truck and need no barn trip wherever they fall in the sequence. */
  const departedLoad = (r) => (r.inv && !r.inv.at_barn && Number(r.inv.load_index) > 0
    ? Number(r.inv.load_index) : null);
  const isAboard = (st, departed) => st.aboard === true ||
    (!st.inserted && departed !== null && Number(st.load_index) <= departed);
  const entryJe = (st) => (Number.isFinite(st.sent_je) ? st.sent_je
    : Number.isFinite(Number(st.je)) && st.je !== null && st.je !== undefined ? Number(st.je)
      : jeOf(orderById.get(st.order_id)));
  /* `runs`: each barn load in driving order, `{ first, je }`, where `first` is the index of the stop
     it begins with. Unknown capacity cannot be packed (packLoads says so and so does approval), so the
     loads stay as they were sent, and a stop inserted on such a truck rides with the stop before it.
     "Unknown" is approval's answer (planningCapacityOf, OS1 review S5), not the raw number: an UNKNOWN
     truck with one recorded load has a capacityOf of that load and still may not be planned, so its
     loads are never re-packed from it. A truck approval accepted was banded at commit with the same
     number planningCapacityOf gives now, so a ready truck packs exactly as day-commit packed it. */
  function loadPlan(r, sequence) {
    const departed = departedLoad(r);
    const cap = planningCapacityOf(r.truck);
    const toLoad = [];
    sequence.forEach((st, i) => { if (!isAboard(st, departed)) toLoad.push({ st, i }); });
    const band = new Map();
    if (cap !== null && cap > 0) {
      const packed = packLoads(toLoad.map(({ st, i }) => ({ id: String(i), je: entryJe(st),
        pieces: piecesFor(orderById.get(st.order_id) || {}, std) })), cap);
      for (const { i } of toLoad) band.set(i, packed.bands.get(String(i)) || 1);
    } else {
      let prev = null;
      for (const { st, i } of toLoad) {
        const b = st.inserted && prev !== null ? prev : (Number(st.load_index) || 1);
        band.set(i, b); prev = b;
      }
    }
    const runs = [];
    for (const { st, i } of toLoad) {
      const last = runs[runs.length - 1];
      if (last && last.band === band.get(i)) last.je += entryJe(st);
      else runs.push({ first: i, band: band.get(i), je: entryJe(st) });
    }
    return { departed, runs };
  }
  /* The first load as it was SENT, which is what the sent barn departure was worked out with. */
  const sentFirstLoadJe = new Map();
  const sentFirstJe = (r) => {
    if (!sentFirstLoadJe.has(r.driver_id)) {
      const p = loadPlan(r, r.sent_remaining);
      sentFirstLoadJe.set(r.driver_id, p.runs.length && p.runs[0].first === 0 ? p.runs[0].je : 0);
    }
    return sentFirstLoadJe.get(r.driver_id);
  };
  /* WAITING FOR THE BARN. As many trucks load at once as the barn has positions (assumptions.reloadPositions: the owner's setting, 2 since 10/24 "two at a time"; the same number the
     optimizer plans with): a driver who gets back while somebody who got there first is still loading
     waits for them. `busy` is the other drivers' loading, from their own walks; first come, first
     loaded, so two drivers never both wait for each other. */
  const barnStart = (busy, arrive, work) => {
    const positions = Math.max(1, Number(assumptions.reloadPositions) || 1);
    const ahead = (busy || []).filter((b) => b.arrive < arrive - 1e-6);
    let begin = arrive;
    for (let guard = 0; guard < 64; guard++) {
      const clash = ahead.filter((b) => b.start < begin + work - 1e-6 && b.end > begin + 1e-6);
      if (clash.length < positions) break;
      begin = Math.min(...clash.map((b) => b.end));
    }
    return begin;
  };
  function walk(r, sequence, busy = null) {
    /* WHERE HE IS, OR THE BARN — AND THOSE ARE NOT THE SAME UNKNOWN
       (5.0H.59, Phase 2).

       Both a BARN anchor and an UNKNOWN one arrive here without coordinates,
       and this line treated them identically: plan from index 0, the barn.

       For BARN that is exactly right — he has not left, so the barn is where he
       is. For UNKNOWN it is a guess dressed as a fact. driver-anchor.mjs says
       so in as many words at the point it returns UNKNOWN: "deliberately not
       the barn". A driver who departed at nine and whose phone has said nothing
       since could be anywhere, and planning him from the barn quietly awards
       him every nearby customer on the strength of a position nobody has.

       An unknown driver is now not planned INTO at all — his remaining route is
       left exactly as it is. Better a day that does not improve than a day
       built on a guess about where a truck is. */
    const from = indexOfDriver.has(r.driver_id) ? indexOfDriver.get(r.driver_id) : 0;
    let cursor = from;
    /* EACH DRIVER'S OWN START (owner cycle, the rolling repair clock): see startOf below. A driver
       whose start nobody knows is not walked at all, rather than walked from a made-up clock. */
    let t = startOf.get(r.driver_id);
    if (t === null || t === undefined || !Number.isFinite(t)) return null;
    const plan = loadPlan(r, sequence);
    const tripAt = new Map(plan.runs.map((run) => [run.first, run]));
    const barnLoads = [];
    /* Nothing has left yet: the first load is loaded inside the sent barn departure. A heavier first
       load than the one that departure was worked out for leaves later by the extra loading; a lighter
       one does not leave before the time the driver was given. */
    let drive = 0, wait = 0, loading = 0, barnWait = 0, reloads = 0;
    if (plan.departed === null && plan.runs.length && plan.runs[0].first === 0) {
      const extra = Math.max(0, loadWorkFor(plan.runs[0].je) - loadWorkFor(sentFirstJe(r)));
      t += extra; loading += extra;
      const work = loadWorkFor(plan.runs[0].je);
      barnLoads.push({ arrive: t - work, start: t - work, end: t });
      tripAt.delete(0);
    }
    const arrivals = [];
    let late = null;

    for (let i = 0; i < sequence.length; i++) {
      const st = sequence[i];

      const run = tripAt.get(i);
      if (run) {
        const toBarn = legMinutes(cursor, 0);
        if (toBarn === null) return null;
        drive += toBarn; t += toBarn;
        /* The engine's own loading model, so a reload here and a reload in the
           morning plan cost the same thing — for the whole load, not one stop of it. */
        const work = loadWorkFor(run.je);
        const begin = barnStart(busy, t, work);
        barnWait += begin - t;
        barnLoads.push({ arrive: t, start: begin, end: begin + work });
        t = begin + work;
        loading += work;
        reloads += 1;
        cursor = 0;
      }

      const to = indexOfOrder.get(st.order_id);
      if (to === undefined) return null;
      const leg = legMinutes(cursor, to);
      if (leg === null) return null;
      drive += leg;
      t += leg;

      const w = windowsFor(st.order_id);
      let servedAt = t;
      if (w) {
        /* The first window this visit can still be served AND FINISHED in (arrive no earlier than it
           opens, be finished by the close; CR1, from d933ec4). This compared only the arrival, so a
           mid-day repair could call a stop kept that would still be unloading after the promise ended. */
        const svc = serviceOf(orderById.get(st.order_id));
        /* planner-fit-1: a wide website window is kept by the arrival (commitments.mjs finishLimit). */
        const usable = w.intervals.find((iv) => Math.max(t, iv.start) + svc <= finishLimit(iv, w.measures, svc) + 1e-6);
        if (!usable) {
          if (!late) {
            late = { order_id: st.order_id,
                     who: st.customer_name || 'A customer',
                     promised: w.text, arrives: hhmm(t) };
          }
        } else if (t < usable.start) {
          wait += usable.start - t;
          servedAt = usable.start;
          t = usable.start;
        }
      }

      arrivals.push({ order_id: st.order_id, at: servedAt,
                      customer_name: st.customer_name, after_reload: !!run });
      t += serviceOf(orderById.get(st.order_id));
      cursor = to;
    }

    /* Home at the end. Paid time does not stop when the last customer does. */
    const backLeg = legMinutes(cursor, 0);
    if (backLeg !== null) { drive += backLeg; t += backLeg; }
    return { arrivals, finish: t, drive, wait, loading, barn_wait: barnWait, reloads,
             barn_loads: barnLoads, late };
  }

  /* WHEN EACH DRIVER'S REMAINING DAY STARTS, for every decision walk and for the times the proposal
   * sends (owner cycle, the rolling repair clock). Every walk used to start at `nowMins`: on a future
   * day that is today's wall clock, so a Friday-afternoon change for Saturday timed the whole day from
   * about 6 PM and refused morning customers as late.
   *   On the route's own day: a driver who has left starts now (Georgia time); a driver still at the
   *   barn starts at the later of now and the barn departure his sent route froze.
   *   On a future day "now" never applies: he starts at his sent barn departure, and when nothing that
   *   was sent says when that is, he is not timed at all (the insertion says why) rather than given
   *   a start nobody stated. */
  const clockToMin = (v) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(v || '').trim());
    if (!m) return null;
    const h = Number(m[1]) % (m[3] ? 12 : 24) + (m[3] && m[3].toUpperCase() === 'PM' ? 12 : 0);
    return h * 60 + Number(m[2]);
  };
  const sentBarnDeparture = (r) => {
    const left = clockToMin(r.leaves_barn);
    if (left !== null) return left;
    /* His barn arrival plus the loading of his FIRST load, not of the whole day: a two-load route
       loads its second load on the reload, and the walk charges it there (rolling-reload-time-1). */
    const arrive = clockToMin(r.starts_at_barn);
    if (arrive !== null) return arrive + loadWorkFor(sentFirstJe(r));
    /* The first sent arrival, less the drive out to it: still what the route was sent with. */
    const first = r.sent_remaining[0];
    const firstAt = first ? (r.sent_times.get(first.order_id) || {}).arrive : null;
    const out = first ? legMinutes(0, indexOfOrder.get(first.order_id)) : null;
    return Number.isFinite(firstAt) && Number.isFinite(out) ? firstAt - out : null;
  };
  /* A DAY IS UNDER WAY WHEN SOMEBODY IS OUT, whatever the calendar says: a driver anchored at or
     between customers is on the road now, so "now" is real for the whole day. Only a day where
     everybody is still at the barn (or unknown) and the date is not today is timed purely from
     what was sent. */
  const underway = liveToday || [...routes.values()].some((r) =>
    r.anchor && r.anchor.kind !== 'BARN' && r.anchor.kind !== 'UNKNOWN');
  const startOf = new Map();
  for (const [driverId, r] of routes) {
    const atBarn = !r.anchor || r.anchor.kind === 'BARN';
    const planned = atBarn ? sentBarnDeparture(r) : null;
    startOf.set(driverId, underway
      ? (atBarn && planned !== null ? Math.max(nowMins, planned) : nowMins)
      : planned);
  }

  /* THE BASELINE: what the day costs if nothing changes. Every candidate is
     measured against this, so "what does accepting this order change" has an
     arithmetic answer rather than an adjective. */
  const baseline = new Map();
  for (const [driverId, r] of routes) {
    baseline.set(driverId, walk(r, r.remaining));
  }

  /* ---- LYLE'S ORDER OF A DRIVER'S DAY, AMONG THE STOPS STILL TO COME (IN-9) ----
   *
   * His SEQUENCE deliveries take the places his deliveries already hold, in his order, and a FIRST
   * delivery goes to the front of what is left (route-pins.mjs arrangeByPins, the least movement that
   * keeps the pin). It is kept unless it has become physically impossible, which is named, never
   * silently skipped:
   *   a customer's promise the sent order keeps and Lyle's order would break;
   *   a hard end (a stated one exactly, an accepted offer with its one tolerance) the sent order keeps;
   *   wood already aboard: a truck that left with the stops of its current load goes to them before
   *   any stop whose wood is still at the barn — Lyle's order cannot put a barn trip in front of them. */
  const hardEndOf = (driverId) => {
    const av = (inputs.availAll || []).find((x) => x.driver_id === driverId);
    if (!av) return null;
    const w = effectiveWindow(av);
    return w && w.end_is_hard && Number.isFinite(w.end_min) ? w.end_min : null;
  };
  const pinReorderBlocked = (r, arranged) => {
    const cur = r.inv && !r.inv.at_barn ? Number(r.inv.load_index) : 0;
    if (cur > 0) {
      let later = false;
      for (const st of arranged) {
        const li = Number(st.load_index);
        if (!Number.isFinite(li)) continue;
        if (li > cur) later = true;
        else if (later) return r.driver_name + '’s truck has left with the wood for ' + (st.customer_name || 'a stop') +
          ', so that order would send him back to the barn first';
      }
    }
    const base = walk(r, r.remaining), next = walk(r, arranged);
    if (base && next) {
      if (next.late && !base.late) {
        return 'it would make ' + next.late.who + ' late (promised ' + next.late.promised + ', about ' + next.late.arrives + ')';
      }
      const end = hardEndOf(r.driver_id);
      if (end !== null && next.finish > end + 1e-6 && !(base.finish > end + 1e-6)) {
        return r.driver_name + ' has to finish by ' + hhmm(end) + ' and it would run to about ' + hhmm(next.finish);
      }
    }
    return null;
  };
  if (rules.any) {
    for (const [driverId, r] of routes) {
      if (r.withdrawn || r.remaining.length < 2) continue;
      const arranged = arrangeByPins(r.remaining, driverId, rules);
      if (arranged.every((st, i) => st === r.remaining[i])) continue;
      const because = pinReorderBlocked(r, arranged);
      if (because) {
        for (const st of r.remaining) {
          const id = String(st.order_id);
          if (rules.rank.has(id) || rules.first.has(id)) pinTrouble.set(id, { because });
        }
        continue;
      }
      r.remaining = arranged;
    }
  }

  /* ==========================================================================
     PLACE EACH UNPLACED CUSTOMER AT THE CHEAPEST POSITION THAT SURVIVES
     ========================================================================== */
  const placements = [];
  const refusals = [];
  const working = new Map([...routes].map(([k, v]) => [k, v.remaining.slice()]));

  /* A PINNED DELIVERY IS PLACED WHERE ITS PIN SAYS (IN-9), and nothing else is placed in front of
     Lyle's FIRST delivery or between his SEQUENCE deliveries out of order (insertionKeepsPins). */
  const pinnedOrder = (id) => rules.driver.has(String(id)) || rules.first.has(String(id)) || rules.rank.has(String(id));
  /* A DRIVER'S DAY HAS AN END, and it is a promise to him: his stated hard end, or null. */
  const hardEndMins = (driverId) => {
    const av = (inputs.availAll || []).find((x) => x.driver_id === driverId);
    const endHard = !!(av && (av.end_is_hard === 1 || av.end_is_hard === true));
    const endMins = av && av.estimated_end ? hhmmToMins(av.estimated_end) : null;
    return endHard && endMins !== null ? endMins : null;
  };
  /* Everybody else's barn loading, from their routes as they stand now (see barnStart). */
  const barnBusyExcept = (driverId) => {
    const busy = [];
    for (const [otherId, other] of routes) {
      if (otherId === driverId || other.withdrawn) continue;
      const w = walk(other, working.get(otherId) || []);
      if (w) busy.push(...w.barn_loads);
    }
    return busy;
  };
  const search = (order, need, keepPins) => {
    let best = null;
    const tried = [];
    let blockedByPin = false;

    for (const [driverId, r] of routes) {
      /* Somebody who has gone home takes nothing else. */
      if (r.withdrawn) continue;
      if (keepPins && rules.driver.has(String(order.id)) && rules.driver.get(String(order.id)) !== String(driverId)) continue;
      const seq = working.get(driverId);
      if (!Number.isFinite(startOf.get(driverId))) {
        tried.push({ driver: r.driver_name, why: 'Nothing sent says when ' + r.driver_name + ' leaves the barn on ' +
          date + ', so HSF cannot time a new customer on his route without guessing.' });
        continue;
      }
      const busy = barnBusyExcept(driverId);
      const base = walk(r, seq, busy);
      if (!base) { tried.push({ driver: r.driver_name, why: 'No road data for this driver.' }); continue; }

      /* CAN HE CARRY IT WITHOUT GOING BACK? This is the question that decides
         whether a late order is cheap or expensive, and it is answered from
         what is in the truck — never from what the truck could hold. */
      /* The truck he is driving TODAY, so wood loaded into a truck he swapped
         out of is not counted as available to the one he swapped into. */
      /* NOBODY IS PLANNED FROM A POSITION NOBODY HAS. A driver who has left the
         barn and whose anchor is UNKNOWN is skipped rather than planned from
         the barn — see the note in walk(). */
      if (r.anchor && r.anchor.kind === 'UNKNOWN') {
        tried.push({ driver: r.driver_name,
          why: r.driver_name + ' left the barn and the app does not know where he is, ' +
            'so nothing can be added to his route without guessing.' });
        continue;
      }

      /* THE WOOD ONLY COMES ACROSS WHEN SOMEBODY SAYS IT DID (5.0H.59, Phase 2A).

         A driver who swapped trucks and left the wood question unanswered can
         still be RELOADED at the barn for a new customer — but nothing already
         aboard may be promised to anybody, because nobody knows which truck it
         is in. Fails closed by making the inventory unknown rather than by
         removing the driver, so he keeps every option that does not depend on
         wood he may not have. */
      const effectiveInv = onboardIsPromisable(switches.get(driverId))
        ? r.inv
        : { ...(r.inv || {}), known: false,
            why: r.driver_name + ' changed trucks and nobody has said what happened ' +
              'to the wood that was on the other one.' };

      const onboard = canServeFromOnboard(effectiveInv, need, { currentTruck: r.truck });
      /* Whether a reload can carry this customer is a PLANNING decision, so it asks what the
         planner and approval ask (OS1 review S5): an UNKNOWN truck with one recorded load has a
         raw capacity number and still cannot be planned. */
      const capacity = planningCapacityOf(r.truck);
      const reloadPossible = capacity !== null && capacity + 1e-9 >= need;

      if (!onboard.ok && !reloadPossible) {
        /* THE REAL REASON, NOT A SUMMARY OF IT (5.0H.59, Phase 2).

           `wrong_truck` and `at_barn` are not `unknown`, so both fell through
           to "Not enough spare wood, and the truck could not carry it even
           reloaded" — which for a truck swap is simply false, and sends
           somebody looking for wood rather than for the other truck. */
        tried.push({ driver: r.driver_name,
          why: (onboard.unknown || onboard.wrong_truck || onboard.at_barn)
            ? onboard.why
            : 'Not enough spare wood, and the truck could not carry it even reloaded.' });
        continue;
      }

      /* Every position AFTER the work that is already fixed. Position 0 is
         "next", which is legal only if he is not already driving to somebody —
         and EN_ROUTE work is not in `remaining`, so that is already true. */
      for (let pos = 0; pos <= seq.length; pos++) {
        if (keepPins && !insertionKeepsPins(seq, pos, order.id, driverId, rules)) { blockedByPin = true; continue; }
        const trial = seq.slice();
        /* Wood he already has needs no barn trip; wood he does not is packed into the loads the
           walk drives — a load still at the barn if it has room, otherwise a load of its own. */
        trial.splice(pos, 0, { order_id: order.id, customer_name: order.customer_name,
                               state: 'FUTURE', inserted: true, aboard: onboard.ok, je: need });
        const w = walk(r, trial, busy);
        if (!w) continue;
        const needsReload = w.reloads > base.reloads;

        /* A STOP ADDED NEVER MAKES ANYBODY EARLIER (rolling-reload-time-1). Every customer already on
           his route is reached no sooner, and he finishes no sooner, than without the new one. A walk
           that says otherwise has left something out — it is how 6:31 came to follow 6:33 — and is
           not offered as a time anybody could be sent. */
        const earlier = w.finish < base.finish - 1 ||
          w.arrivals.some((a, j) => j !== pos && base.arrivals[j < pos ? j : j - 1] &&
            a.at < base.arrivals[j < pos ? j : j - 1].at - 1);
        if (earlier) {
          tried.push({ driver: r.driver_name, position: pos,
            why: 'HSF could not time ' + (order.customer_name || 'this customer') + ' on ' + r.driver_name +
              '’s route honestly, so it is not offered there.' });
          continue;
        }

        const broke = w.late;
        if (broke) {
          tried.push({ driver: r.driver_name, position: pos,
            why: 'Would make ' + broke.who + ' late — they were promised ' +
                 broke.promised + ' and this arrives about ' + broke.arrives + '.' });
          continue;
        }

        /* A DRIVER'S DAY HAS AN END, and it is a promise to him. */
        const endMins = hardEndMins(driverId);
        if (endMins !== null && w.finish > endMins + 1e-6) {
          tried.push({ driver: r.driver_name, position: pos,
            why: r.driver_name + ' has to finish by ' + hhmm(endMins) +
                 ' and this would run to about ' + hhmm(w.finish) + '.' });
          continue;
        }

        const extraMinutes = Math.round(w.finish - base.finish);
        const extraDrive = Math.round(w.drive - base.drive);
        const extraLoading = Math.round((w.loading || 0) - (base.loading || 0));

        const candidate = {
          driver_id: driverId, driver_name: r.driver_name,
          position: pos,
          after: pos === 0 ? null : (seq[pos - 1] && seq[pos - 1].customer_name),
          extra_paid_minutes: extraMinutes,
          extra_drive_minutes: extraDrive,
          extra_loading_minutes: extraLoading,
          needs_reload: needsReload,
          /* Barn trips this adds to his day: 0 when it rides on a load already going, or on the truck. */
          reloads_added: Math.max(0, w.reloads - base.reloads),
          extra_barn_wait_minutes: Math.round((w.barn_wait || 0) - (base.barn_wait || 0)),
          from_onboard: onboard.ok,
          anchor: r.anchor,
          onboard_why: onboard.why,
          arrivals: w.arrivals
        };
        /* THE MINUTES NOW CARRY THE COST, so the ranking is simply the
           minutes. The earlier version added a flat 45-minute penalty for a
           reload BECAUSE the walk did not charge one — a thumb on the scale
           standing in for arithmetic that was missing. With the barn trip in
           the walk, the penalty would be charging for it twice. */
        const score = extraMinutes;
        if (!best || score < best.score) best = { ...candidate, score };
      }
    }
    if (!best && blockedByPin) {
      tried.push({ driver: null, why: 'The only places left would break the order the owner set for that route.' });
    }
    return { best, tried };
  };

  /* ---- A CUSTOMER WHOSE OWN CHANGE NO LONGER FITS WHERE THEY WERE SENT (rolling-reload-time-1) ----
   *
   * This engine only ever placed orders that were on NOBODY's route. A customer already on one whose
   * promise then changed stayed exactly where the day was sent: on 10/17 a new order sent as Warrick's
   * first stop was given 7:00-8:00 PM, and the repair kept it first and simply waited, so every
   * customer after it ran 8 to 10 PM and the send check (correctly) refused the day.
   *
   * So a route that no longer works as sent (somebody's promise is missed, or the driver runs past his
   * hard end) gives up ONE customer with a stated promise whose removal makes the rest of it work, and
   * that customer is placed again by the same search as a new order, from the same honest walk: at the
   * end of his day as a final extra load when that is where the promise and his hours fit. If nowhere
   * fits, they go back exactly where they were, so nothing is ever dropped, and the day is no worse than
   * it was sent. Wood already on the truck, a pinned delivery, and a route nobody can time are left
   * alone. */
  const reseated = new Map();          /* order_id -> { from, index, entry } */
  for (const [driverId, r] of routes) {
    if (r.withdrawn || !Number.isFinite(startOf.get(driverId)) || (r.anchor && r.anchor.kind === 'UNKNOWN')) continue;
    const seq = working.get(driverId);
    const end = hardEndMins(driverId);
    const broken = (w) => !!w && (!!w.late || (end !== null && w.finish > end + 1e-6));
    const busy = barnBusyExcept(driverId);
    if (!broken(walk(r, seq, busy))) continue;
    const departed = departedLoad(r);
    for (let i = 0; i < seq.length; i++) {
      const st = seq[i];
      if (!orderById.has(st.order_id) || !windowsFor(st.order_id) || pinnedOrder(st.order_id) ||
          isAboard(st, departed)) continue;
      const w = walk(r, seq.slice(0, i).concat(seq.slice(i + 1)), busy);
      if (!w || broken(w)) continue;
      reseated.set(String(st.order_id), { from: driverId, index: i, entry: st });
      seq.splice(i, 1);
      break;
    }
  }

  /* What every remaining customer's time is before anything is added, by the same walk, for the
     check at the end that adding a stop made nobody earlier. */
  const beforeAdding = new Map();
  for (const [driverId, r] of routes) {
    const seq = working.get(driverId).slice();
    const w = walk(r, seq);
    beforeAdding.set(driverId, new Map(((w && w.arrivals) || []).map((a, i) => [seq[i], a.at])));
  }

  const toPlace = [...[...reseated.keys()].map((id) => orderById.get(id)), ...unplaced];
  for (const order of toPlace) {
    const need = jeOf(order);
    const id = String(order.id);
    let { best, tried } = search(order, need, true);
    if (!best && reseated.has(id)) {
      /* Nowhere better: back exactly where it was sent. */
      const back = reseated.get(id);
      reseated.delete(id);
      const list = working.get(back.from);
      list.splice(Math.min(back.index, list.length), 0, back.entry);
      continue;
    }
    if (!best && pulled.has(id)) {
      /* LYLE'S DRIVER CANNOT TAKE IT: it goes back exactly where it was, and he is told why. */
      const back = pulled.get(id);
      const why = (tried.find((t) => /promised|finish by|wood|barn/.test(t.why || '')) || tried[0] || {}).why;
      pinTrouble.set(id, { because: why ? String(why).replace(/\.$/, '') : null });
      const list = working.get(back.from);
      list.splice(Math.min(back.index, list.length), 0, back.entry);
      continue;
    }
    if (!best && pinnedOrder(id)) {
      /* Its own pin cannot be kept anywhere: placed where it fits, and named (PIN_NOT_KEPT). */
      const loose = search(order, need, false);
      if (loose.best) {
        const why = (tried.find((t) => /promised|finish by|wood|barn/.test(t.why || '')) || tried[0] || {}).why;
        pinTrouble.set(id, { because: why ? String(why).replace(/\.$/, '') : null });
        best = loose.best;
      } else {
        tried = loose.tried;
      }
    }

    if (best) {
      /* Placed exactly as it was costed: on the truck when its wood is aboard, packed into a barn load
         when it is not, so the times the proposal sends walk the same loads. */
      working.get(best.driver_id).splice(best.position, 0, {
        order_id: order.id, customer_name: order.customer_name, state: 'FUTURE', inserted: true,
        aboard: !!best.from_onboard, je: need });
      placements.push({ ...best, order_id: order.id, customer_name: order.customer_name,
                        je: need, ...(reseated.has(id) ? { reseated: true } : {}) });
    } else {
      /* WHY NOT, IN THE WORDS OF THE THING IT WOULD HAVE COST. */
      const promise = tried.find((t) => /promised/.test(t.why || ''));
      refusals.push({
        order_id: order.id, customer_name: order.customer_name, je: need,
        why: promise ? promise.why
          : (tried[0] && tried[0].why) || 'No driver on this day can take it.',
        alternatives: tried.slice(0, 4)
      });
    }
  }

  /* ---- WHEN EACH CUSTOMER IS REACHED, AS THIS PROPOSAL WOULD SEND IT (owner cycle defect 1) ----
   *
   * A sent repair used to carry order ids only, and approval froze whatever times the artifact held:
   * NULL. Every approved arrival on the day was erased, the day-before text had no time to give (and
   * read the NULL as midnight), and a later hard end could no longer see the day running past it.
   * An approval freezes the times its plan computed, so this one does too, on the local clock:
   *   work already fixed (done, started, en route) keeps the times it was sent with;
   *   the rest is walked in its final order from where the day really starts: the barn departure the
   *   sent route froze (or his stated start, plus loading), and on the day itself never before now.
   * A driver whose start nobody knows gets no invented clock: his moveable times stay unknown. */
  const timesFor = (r, seq) => {
    const out = new Map();
    if (!seq.length) return out;
    /* The same walk the placement was costed with: every barn trip of the final order, and the barn
       queue behind the other drivers' final routes. */
    const w = walk(r, seq, barnBusyExcept(r.driver_id));
    for (const a of (w && w.arrivals) || []) {
      out.set(a.order_id, { arrive: Math.round(a.at),
        depart: Math.round(a.at + serviceOf(orderById.get(a.order_id))) });
    }
    return out;
  };

  /* ---- THE PROPOSAL, in the shape the approval accepts ---- */
  const assignments = [];
  for (const [driverId, r] of routes) {
    const seq = working.get(driverId);
    const walked = timesFor(r, seq);
    const stops = [...r.fixed, ...seq].map((st, i) => {
      const fixed = !MOVEABLE.has(st.state);
      const t = fixed ? (r.sent_times.get(st.order_id) || {}) : (walked.get(st.order_id) || {});
      return {
        order_id: st.order_id,
        customer_name: st.customer_name,
        stop_sequence: i + 1,
        fixed,
        state: st.state,
        planned_arrival_min: Number.isFinite(t.arrive) ? t.arrive : null,
        planned_departure_min: Number.isFinite(t.depart) ? t.depart : null,
        ...(st.visit && st.visit.split ? { visit: st.visit } : {})
      };
    });
    if (stops.length) {
      const start = !r.anchor || r.anchor.kind === 'BARN' ? clockToMin(r.starts_at_barn) : null;
      assignments.push({ driver_id: driverId, driver_name: r.driver_name, stops,
        starts_at_barn: start === null ? null : clockFromMinutes(start) });
    }
  }

  /* ---- WHAT CHANGED, for a person ---- */
  const wasDriver = new Map();
  for (const a of committed.assignments) {
    for (const st of a.stops) wasDriver.set(st.order_id, a.driver_name || a.driver_id);
  }
  const moves = [];
  for (const a of assignments) {
    for (const st of a.stops) {
      const from = wasDriver.get(st.order_id);
      const to = a.driver_name || a.driver_id;
      if (!from) moves.push({ order_id: st.order_id, who: st.customer_name, from: null, to, kind: 'JOINS' });
      else if (from !== to) moves.push({ order_id: st.order_id, who: st.customer_name, from, to, kind: 'MOVES' });
    }
  }

  const protectedStates = ['DONE', 'STARTED', 'EN_ROUTE'];
  const protectedMoved = moves.filter((m) => {
    const w = work.get(m.order_id);
    return w && protectedStates.includes(w.state);
  });

  /* ---- LYLE'S PINS, CHECKED ON THE PROPOSAL ITSELF (IN-9) ----
     Not assumed from the steps above: judged on the final assignments, over the stops this repair
     was allowed to arrange, by the one checker (route-pins.mjs pinsNotKept). Each one it does not keep
     carries the physical reason when the steps above found one. */
  const pinsMissed = rules.any
    ? pinsNotKept({ assignments }, dayPins, { drivingIds: new Set([...stillDriving].map(String)) }).map((p) => {
        const t = pinTrouble.get(String(p.order_id)) || {};
        const why = t.why || p.why;
        const o = orderById.get(p.order_id);
        return { ...p, why, customer_name: (o && o.customer_name) || null,
          what: pinNotKeptWords({ ...p, why }, { customer: o && o.customer_name,
            driverName: p.driver_id ? nameOfDriver.get(String(p.driver_id)) : null, because: t.because || null }) };
      })
    : [];

  /* ---- ADDING A STOP MADE NOBODY EARLIER, CHECKED ON THE PROPOSAL ITSELF (rolling-reload-time-1) ----
     The search already refuses any single position that would; this is the same promise judged on the
     final routes, by the same walk, so a proposal that breaks it says so (`times_honest: false`) and
     plan.js does not offer it as the answer. */
  const timesNotHonest = [];
  for (const [driverId, r] of routes) {
    const was = beforeAdding.get(driverId);
    if (!was || !was.size) continue;
    const seq = working.get(driverId);
    const w = walk(r, seq);
    if (!w) continue;
    seq.forEach((st, i) => {
      const at = was.get(st);
      if (at !== undefined && w.arrivals[i] && w.arrivals[i].at < at - 1) {
        timesNotHonest.push({ driver_id: driverId, order_id: st.order_id, customer_name: st.customer_name,
          was_minutes: Math.round(at), now_minutes: Math.round(w.arrivals[i].at) });
      }
    });
  }

  const totalExtra = placements.reduce((n, p) => n + (p.extra_paid_minutes || 0), 0);
  /* Barn trips added, not placements that needed wood: one new load is one reload, however it is counted. */
  const reloadsAdded = placements.reduce((n, p) => n + (p.reloads_added || 0), 0);

  return {
    date,
    kind: 'ROLLING',
    assignments,
    now_minutes: nowMins,
    road_basis: roadBasis,
    /* Set only when the month's road-data budget is used up (maps-cost-1). */
    road_note: roadNote,
    anchors: [...anchors.entries()].map(([driver_id, a]) => ({ driver_id, ...a })),
    inventory: [...inventory.entries()].map(([driver_id, i]) => ({ driver_id, ...i })),
    summary: {
      placed: placements,
      refused: refusals,
      moves,
      protected_moved: protectedMoved,
      done_count: [...work.values()].filter((w) => w.state === 'DONE').length,
      /* Split out, because "2 deliveries done" over one delivery and one
         cancellation is a sentence that is not true. */
      delivered_count: [...work.values()].filter((w) => w.outcome === 'DELIVERED').length,
      cancelled_count: [...work.values()].filter((w) => w.outcome === 'CANCELED').length,
      started_count: [...work.values()].filter((w) => w.state === 'STARTED').length,
      en_route_count: [...work.values()].filter((w) => w.state === 'EN_ROUTE').length,
      future_count: [...work.values()].filter((w) => w.state === 'FUTURE').length,
      extra_paid_minutes: totalExtra,
      reloads_added: reloadsAdded,
      withdrawn,
      /* Drivers still driving whose sent route says nothing about when they leave the barn (a day
         approved as arranged by hand before replan-after-drop-1 froze no times). Nothing can be timed
         onto their routes; plan.js answers with the whole-day repair while the day has not started. */
      untimed_drivers: [...routes.entries()]
        .filter(([driverId, r]) => !r.withdrawn && !Number.isFinite(startOf.get(driverId)))
        .map(([driver_id, r]) => ({ driver_id, driver_name: r.driver_name })),
      /* Lyle's pins this proposal does not keep, each with the reason (IN-9). Empty when all are kept. */
      pins_not_kept: pinsMissed,
      sendable: protectedMoved.length === 0 && placements.length > 0 && timesNotHonest.length === 0,
      /* Times are computed from real anchors and real road data, so they are
         not the estimates the barn-start repair had to label. When the road
         provider was unavailable they are, and this says which. */
      times_are_estimates: roadBasis === 'ESTIMATED',
      /* Every barn trip is in the times, and adding a stop made nobody earlier. False means these
         times cannot be sent; plan.js falls back to the whole-day repair (rolling-reload-time-1). */
      times_honest: timesNotHonest.length === 0,
      times_not_honest: timesNotHonest
    },
    committed
  };
}

function hhmmToMins(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/* THE AUTOMATIC REPAIR, AT MOST ONCE IN TEN MINUTES PER DAY WHILE ONLY THE TRUCKS MOVE (maps-cost-1, 2026-11-07).
 *
 * plan.js runs the rolling repair on every open of a sent day that has changed, to show "this day
 * has changed, here is the recommended change". Every run asked the road from where each truck is
 * now, and a moving truck is a new place every time, so a Saturday of opening the plan bought every
 * truck's road over and over (the investigation of 11/7: most of that day's ~$50-80).
 *
 * Now the automatic answer is kept per day for ten minutes and reused while nothing but the trucks'
 * positions has changed; a new send, an order change, a delivery or a barn event is a new question
 * at once (automaticAnswerKey: a cancellation must never leave the screen showing spare wood beside
 * a recommendation that still drives back to the barn). Only the
 * automatic look is throttled: REVIEW REPAIR (?replan=1) always computes fresh. The drivers'
 * positions and what is on their trucks are read fresh on every open (cheap, no Google), so the
 * dots on the screen are never ten minutes old even when the recommendation is. Nothing about a
 * driver's position is stored in rolling_auto_answers. */
export const AUTOMATIC_REPAIR_EVERY_MS = 10 * 60 * 1000;
/* A placement names the anchor it was costed from; the stored copy keeps what it says, not where. */
const POSITION_KEYS = new Set(['lat', 'lng', 'latitude', 'longitude', 'accuracy_m']);

/* WHAT THE STORED ANSWER WAS ABOUT. A real change (an order cancelled or added, a delivery made, a
   load leaving the barn, a driver's hours, a new send) is a new question at once; only a truck moving
   is absorbed by the ten minutes. The input hash already leaves trucks' road legs out (0119 /
   day-commit.mjs), and the latest delivery and barn events cover what the hash does not read. */
async function automaticAnswerKey(db, date, inputHash) {
  const commit = await db.prepare(
    `SELECT id FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'
      ORDER BY created_at DESC LIMIT 1`).bind(date).first().catch(() => null);
  const hash = inputHash !== undefined && inputHash !== null ? String(inputHash)
    : await computeInputHash(db, date).then(String).catch(() => '');
  const facts = await db.prepare(
    `SELECT (SELECT COUNT(*) || '@' || COALESCE(MAX(e.server_received_at), '') FROM completion_events e
               JOIN route_stops s ON s.id = e.route_stop_id JOIN routes r ON r.id = s.route_id
              WHERE r.route_date = ?) AS done,
            (SELECT COUNT(*) || '@' || COALESCE(MAX(created_at), '') FROM route_load_events
              WHERE delivery_date = ?) AS loads`).bind(date, date).first().catch(() => null);
  return [commit && commit.id ? String(commit.id) : '', hash,
    facts ? String(facts.done || '') : '', facts ? String(facts.loads || '') : ''].join('|');
}

export async function automaticRollingRepair(db, env, date, { now = Date.now(), inputHash = null } = {}) {
  const commitId = await automaticAnswerKey(db, date, inputHash);
  let kept = null;
  try {
    kept = await db.prepare(
      `SELECT commit_id, computed_at, answer_json FROM rolling_auto_answers WHERE delivery_date = ?`
    ).bind(date).first();
  } catch { kept = null; }
  const keptAt = kept ? Date.parse(kept.computed_at) : NaN;
  if (kept && String(kept.commit_id || '') === commitId && Number.isFinite(keptAt) &&
      now >= keptAt && now - keptAt < AUTOMATIC_REPAIR_EVERY_MS) {
    let answer = null;
    try { answer = JSON.parse(kept.answer_json); } catch { answer = null; }
    if (answer) {
      const anchors = await driverAnchors(db, date, { now }).catch(() => null);
      const inventory = await onboardInventory(db, date).catch(() => null);
      return { ...answer,
        anchors: anchors ? [...anchors.entries()].map(([driver_id, a]) => ({ driver_id, ...a })) : null,
        inventory: inventory ? [...inventory.entries()].map(([driver_id, i]) => ({ driver_id, ...i })) : null,
        throttled: true, checked_at: kept.computed_at };
    }
  }
  const repaired = await rollingRepair(db, env, date, { now, screen: 'rolling-auto' });
  const answer = repaired && Array.isArray(repaired.assignments) && repaired.assignments.length
    ? { has_assignments: true, kind: repaired.kind || 'ROLLING', summary: repaired.summary,
        road_basis: repaired.road_basis || null, road_note: repaired.road_note || null }
    : { has_assignments: false };
  const at = new Date(now).toISOString();
  try {
    await db.prepare(
      `INSERT INTO rolling_auto_answers (delivery_date, commit_id, computed_at, answer_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (delivery_date) DO UPDATE SET commit_id = excluded.commit_id,
         computed_at = excluded.computed_at, answer_json = excluded.answer_json`
    ).bind(date, commitId, at, JSON.stringify(answer, (k, v) => (POSITION_KEYS.has(k) ? undefined : v))).run();
  } catch { /* without 0119 the repair simply runs every time, as before */ }
  return { ...answer,
    anchors: repaired ? repaired.anchors || null : null,
    inventory: repaired ? repaired.inventory || null : null,
    throttled: false, checked_at: at };
}
