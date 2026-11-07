/* ROOM BEFORE THE END OF A CUSTOMER'S WINDOW (live-dispatch-1; ON_TIME_ROOT_CAUSE_2026-11-07, fix #2).
 *
 * Mr. Mullingham was planned at 4:14 PM against a 4:30 end: the 4th stop of a trainee's first day, after a reload. The 8 PM
 * check passed it because 4:14 is "inside 2:30-4:30". The season's median driver-day finishes 30 minutes after plan and
 * the 80th percentile 86 minutes after, so 16 minutes of room fails most days.
 *
 * THE RULE (said, never silently enforced): a planned arrival should be at least
 *   30 minutes before the end of the window for a driver's 1st stop,
 *   45 for his 2nd,
 *   60 for his 3rd or later, or for any stop right after a reload.
 * A stop with less room is a WARNING on the approval and the send check ("Mr. Mullingham: 16 min of room, the rule asks 60"),
 * so it is fixed before the night-before texts go out. It does not move the solver's search (that is a planner change of
 * its own, after the owner sees how often it fires). */

import { commitmentInterval } from './commitments.mjs';

export function slackRequired(position, afterReload) {
  if (afterReload || position >= 3) return 60;
  return position === 2 ? 45 : 30;
}

const clock = (m) => {
  const x = ((Math.round(m) % 1440) + 1440) % 1440, h = Math.floor(x / 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(x % 60).padStart(2, '0') + (h < 12 ? ' AM' : ' PM');
};

/* stops: [{ order_id, customer_name, planned_arrival_min, load_index?, window_text }] in driving order for one driver.
   Returns the stops under the rule: { order_id, customer_name, room, required, position, after_reload, what }. */
export function tightStops(stops) {
  const out = [];
  let position = 0, prevLoad = null;
  for (const s of stops || []) {
    position += 1;
    const load = Number(s.load_index) || null;
    const afterReload = prevLoad !== null && load !== null && load > prevLoad;
    if (load !== null) prevLoad = load;
    const arrive = Number(s.planned_arrival_min);
    if (!Number.isFinite(arrive) || !s.window_text) continue;
    let iv = null;
    try { iv = commitmentInterval(s.window_text); } catch { iv = null; }
    const ivs = iv && Array.isArray(iv.intervals) ? iv.intervals : [];
    const w = ivs.find((x) => arrive >= x.start - 0.5 && arrive <= x.end + 0.5);
    if (!w) continue;                                       /* outside every window: the promise checks say so */
    const room = Math.round(w.end - arrive);
    const required = slackRequired(position, afterReload);
    if (room >= required) continue;
    out.push({ order_id: s.order_id, customer_name: s.customer_name || null, room, required, position, after_reload: afterReload,
      what: (s.customer_name || 'A customer') + ' is planned at ' + clock(arrive) + ', ' + room + ' min before the end of ' +
        s.window_text + '. The rule asks ' + required + ' min for ' + (afterReload ? 'a stop right after a reload'
          : position >= 3 ? 'a 3rd or later stop' : position === 2 ? 'a 2nd stop' : 'a 1st stop') +
        ': move them earlier, or text a wider time.' });
  }
  return out;
}
