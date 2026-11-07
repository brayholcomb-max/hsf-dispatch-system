/* THE JUNIOR SPEED GOAL — coaching only (live-dispatch-1, owner Bray 2026-11-07: "Junior time is too long, especially
 * unloading").
 *
 * The driver's stop screen shows "Goal: 50 min for a Junior" and the minutes since he tapped PARKED, with a gentle
 * word once the goal has passed (no buzzer, nothing red). Four taps are recorded so the speed report can split the
 * stop: PARKED, START UNLOAD (UNLOAD_STARTED), STACKED, COMPLETE.
 *
 *   before unloading      PARKED -> UNLOAD_STARTED      (the door, the agenda, where to stack)
 *   unloading + stacking  UNLOAD_STARTED -> STACKED     (wood off the truck and stacked; one span, no "truck empty" tap)
 *   after stacking        STACKED -> COMPLETE           (the count, photos, payment, the review ask)
 *
 * THE PLANNER IS NOT TOLD THIS NUMBER. The goal is what the owner wants drivers to aim for; the planner keeps the
 * realistic service minutes it learned (optimizer defaults, plan-actuals), so promises are made on real times. The
 * Driver app carries the same 50 (app.js JUNIOR_GOAL_MINUTES); tests/backend/live-dispatch.test.mjs holds them equal. */

export const JUNIOR_GOAL_MINUTES = 50;

/* The goal for a stop's lines, or null when the stop is not Juniors only (the owner set a goal for a Junior). */
export function juniorGoalFor(lines) {
  const list = Array.isArray(lines) ? lines.filter((l) => l && l.package) : [];
  if (!list.length || list.some((l) => String(l.package).toUpperCase() !== 'JUNIOR')) return null;
  const n = list.reduce((s, l) => s + (Number(l.quantity) || 1), 0);
  return n > 0 ? { juniors: n, minutes: JUNIOR_GOAL_MINUTES * n } : null;
}

const mins = (a, b) => {
  const x = Date.parse(String(a || '')), y = Date.parse(String(b || ''));
  if (!Number.isFinite(x) || !Number.isFinite(y) || y < x) return null;
  return Math.round((y - x) / 6000) / 10;
};

/* The split of one stop from its taps; each part null when a tap is missing. */
export function stopSplit({ parkedAt, unloadAt, stackedAt, completeAt }) {
  return {
    before_unload: mins(parkedAt, unloadAt),
    unload_and_stack: mins(unloadAt, stackedAt),
    after_stack: mins(stackedAt, completeAt),
    total: mins(parkedAt, completeAt)
  };
}
