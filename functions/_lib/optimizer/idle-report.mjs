/* IDLE TIME IS A FIRST-CLASS PLAN FACT (no-idle-1, owner Bray 2026-11-07).
 *
 * "I do not want a driver to ever be waiting around. This should never, ever happen." "The logistics need to be
 * perfect. These guys need to be working the whole time." Saturday 11/7, plan v9: Conrad Halvard finished Patrick about
 * 2:13 PM and had nothing until Dan at 5:00 PM, because Dan's time_commitment had been set to 5:00pm-6:30pm. Dan had
 * only asked for "tomorrow evening". Pay runs from the told barn time to the last delivery, so every parked minute is
 * pure cost, and nothing on the plan said it was there.
 *
 * IDLE = minutes a driver sits parked for a CUSTOMER'S window to open (schedule.ts idleMinutes): not driving, not
 * loading, not the reload queue. The objective already prices it (evaluate.ts idlePenalty); this reads the FINAL day
 * and says, per driver, how much there is, and per wait over the warning line (assumptions.idleWarnMinutes, 15):
 *
 *   says   "Conrad waits 2 h 47 min before Dan Price"
 *   fixes  ASK_EARLIER   the customer could be reached at `ready` with no wait: ask them (never planned as a promise)
 *          OTHER_DRIVER  the same stop on another driver's day, when that leaves less waiting and keeps every hard
 *                        limit (scored by the same evaluator; a pinned, split or referred stop is never offered)
 *          PULL_FORWARD  (added by plan.js, which can read other days) later-day orders that could fill the gap
 *
 * Pure: never changes the plan, never relaxes a limit. A few dozen days scored per wait over the line. */
import { evaluate } from './vendor/optimizer/evaluate.ts';
import { cloneSolution } from './vendor/optimizer/model.ts';
import { insertionTries } from './why-unplaced.mjs';

export const IDLE_WARN_MINUTES = 15;

const clock = (m) => {
  if (!Number.isFinite(m)) return null;
  const t = Math.round(m), h = Math.floor(t / 60) % 24, mm = ((t % 60) + 60) % 60;
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
const first = (name) => String(name || 'The driver').trim().split(/\s+/)[0];

/* "2 h 47 min", "45 min", "1 h". */
export function durationWords(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return r + ' min';
  return h + ' h' + (r ? ' ' + r + ' min' : '');
}

/* The asked-for time, up to the next quarter hour: "around 2:15 PM". */
export const upToQuarter = (m) => Math.ceil(Math.round(m) / 15) * 15;

function personOf(input, d) {
  const dr = input.drivers[d] || {};
  return { id: dr.partOf || dr.driverId || null, name: dr.driverName || null };
}

/* A stop the planner may not give to another driver: pinned (owner, referral, split part) or one trip of an order. */
function heldBy(input, u) {
  const st = input.stops[u];
  if (!st) return 'UNKNOWN';
  if (st.splitPart) return 'SPLIT';
  if (st.parentOrderId) return 'TRIPS';
  const pin = (input.driverPins || []).find((p) => p && p.orderId === st.orderId);
  if (pin) return 'PINNED';
  return null;
}

/* The cheapest place for stop u on any OTHER person's day that waits less in total. */
function otherDriverFix(input, solution, base, u, d) {
  const held = heldBy(input, u);
  if (held) return { held };
  const me = personOf(input, d).id;
  const without = cloneSolution(solution);
  for (const loads of without.driverLoads) for (const l of loads) l.stops = l.stops.filter((x) => x !== u);
  without.unassigned = [...(without.unassigned || []), u];
  let best = null;
  for (const { d: to, t } of insertionTries(without, input, u)) {
    if (personOf(input, to).id === me) continue;
    const e = evaluate(t, input, true);
    if (!e.feasible) continue;
    if (!(e.idleMinutes < base.idleMinutes - 5)) continue;
    if (!best || e.score < best.e.score) best = { to, e };
  }
  if (!best) return null;
  const who = personOf(input, best.to);
  const sch = best.e.schedules.find((x) => x.driverIndex === best.to);
  const extraCents = Math.round(((best.e.laborDollars || 0) - (base.laborDollars || 0)) * 100);
  return { to_driver_id: who.id, to_driver_name: who.name, idle_after_min: Math.round(best.e.idleMinutes),
    idle_before_min: Math.round(base.idleMinutes), done_at: sch ? clock(sch.end) : null, labor_delta_cents: extraCents };
}

/**
 * @returns { warn_over_minutes, total_minutes, by_driver: [{ driver_id, driver_name, idle_minutes }],
 *            gaps: [{ driver_id, driver_name, order_id, customer_name, after, minutes, ready_min, from, until, says,
 *                     fixes: [{ kind, says, ... }] }] }
 */
export function idleReport(input, solution, evaluation, assignments) {
  const a = input.assumptions || {};
  const warn = Number.isFinite(Number(a.idleWarnMinutes)) ? Number(a.idleWarnMinutes) : IDLE_WARN_MINUTES;
  const schedules = (evaluation && evaluation.schedules) || [];
  const byPerson = new Map();
  const gaps = [];
  for (const sch of schedules) {
    const who = personOf(input, sch.driverIndex);
    const row = byPerson.get(who.id) || { driver_id: who.id, driver_name: who.name, idle_minutes: 0 };
    row.idle_minutes += Number(sch.idleMinutes) || 0;
    byPerson.set(who.id, row);
    for (const load of sch.loads || []) {
      let prev = null;
      for (const sst of load.stops || []) {
        const w = Number(sst.waitMinutes) || 0;
        const st = input.stops[sst.stopIndex] || {};
        if (w > warn + 1e-9) {
          const prevStop = prev ? input.stops[prev.stopIndex] : null;
          gaps.push({ driver_id: who.id, driver_name: who.name, driverIndex: sch.driverIndex, stopIndex: sst.stopIndex,
            order_id: st.parentOrderId || st.orderId, customer_name: st.customerName || null,
            after: prevStop ? (prevStop.customerName || 'the stop before')
              : ((sch.loads || []).indexOf(load) > 0 ? 'his reload at the barn' : 'leaving the barn'),
            minutes: Math.round(w), ready_min: Math.round(sst.readyAt ?? (sst.arrival - w)), arrival_min: Math.round(sst.arrival),
            from: clock(sst.readyAt ?? (sst.arrival - w)), until: clock(sst.arrival),
            told: Number.isFinite(st.toldStart) ? { start_min: st.toldStart, end_min: st.toldEnd } : null });
        }
        prev = sst;
      }
    }
  }
  const out = [];
  for (const g of gaps.sort((x, y) => y.minutes - x.minutes)) {
    const name = g.customer_name || 'the next customer';
    const fixes = [];
    const ask = upToQuarter(g.ready_min + 5);
    if (ask < g.arrival_min) {
      fixes.push({ kind: 'ASK_EARLIER', at_min: ask, at: clock(ask),
        says: 'Ask ' + name + ' if ' + first(g.driver_name) + ' can come around ' + clock(ask) + ' instead of ' + g.until +
          '. If they say yes, record it on the order (What they asked for) and plan again.' });
    }
    let other = null;
    try { other = otherDriverFix(input, solution, evaluation, g.stopIndex, g.driverIndex); } catch { other = null; }
    if (other && other.to_driver_id) {
      fixes.push({ kind: 'OTHER_DRIVER', to_driver_id: other.to_driver_id, to_driver_name: other.to_driver_name,
        idle_before_min: other.idle_before_min, idle_after_min: other.idle_after_min, done_at: other.done_at,
        labor_delta_cents: other.labor_delta_cents,
        says: 'Give ' + name + ' to ' + first(other.to_driver_name) + ': the day waits ' + durationWords(other.idle_after_min) +
          ' in all instead of ' + durationWords(other.idle_before_min) + (other.done_at ? ', ' + first(other.to_driver_name) +
          ' done about ' + other.done_at : '') + '. Pin it on the route to try it.' });
    } else if (other && other.held) {
      fixes.push({ kind: 'HELD', held: other.held,
        says: name + ' stays with ' + first(g.driver_name) + (other.held === 'PINNED' ? ' (pinned to him)' :
          other.held === 'SPLIT' ? ' (the split you set)' : ' (one driver per order)') + '.' });
    }
    out.push({ driver_id: g.driver_id, driver_name: g.driver_name, order_id: g.order_id, customer_name: g.customer_name,
      after: g.after, minutes: g.minutes, ready_min: g.ready_min, arrival_min: g.arrival_min, from: g.from, until: g.until,
      told: g.told,
      says: first(g.driver_name) + ' waits ' + durationWords(g.minutes) + ' before ' + name,
      detail: first(g.driver_name) + ' is free from about ' + g.from + ' (after ' + g.after + ') and ' + name +
        '’s time starts ' + g.until + '. That is ' + durationWords(g.minutes) + ' of paid waiting.',
      fixes });
  }
  return {
    warn_over_minutes: warn,
    total_minutes: Math.round((evaluation && evaluation.idleMinutes) || 0),
    priced: { per_minute_dollars: Number(a.idlePenaltyPerMinute) || 0, penalty_dollars: Math.round(((evaluation && evaluation.idlePenalty) || 0) * 100) / 100 },
    by_driver: [...byPerson.values()].map((r) => ({ ...r, idle_minutes: Math.round(r.idle_minutes) })),
    gaps: out
  };
}
