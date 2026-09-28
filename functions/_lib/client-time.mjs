/* THE PHONE'S CLOCK, TRUSTED ONLY AS FAR AS IT IS PLAUSIBLE (OS1 field lane, plan D gap 3).
 *
 * A barn has no signal. A driver taps LEAVE THE BARN or LEFT BARN there, the phone saves it, and
 * the request reaches the server when the truck finds a bar, which can be an hour down the road.
 * If the server stamps its own receipt time, the shift starts an hour late and the driver is
 * short-paid for it. If the server believes any time a phone says, a wrong clock (or a hand-set
 * one) can stretch a shift to anything.
 *
 * So the phone's time is kept only when it describes something that could have happened:
 *   - it parses as a real instant;
 *   - it is not after the receipt (a phone a little ahead is clamped to the receipt, up to
 *     SKEW_MS; further ahead than that is not believed at all);
 *   - it is not before `notBefore` when one is given (for a departure: the route's approval,
 *     because nobody leaves on a route that did not exist yet);
 *   - it is no more than `maxAgeHours` before the receipt (12 h: a Saturday, never a week).
 * Anything else returns null, and the caller falls back to the receipt time exactly as before.
 * This never invents a time; it only chooses between two it was given. */

export const SKEW_MS = 2 * 60 * 1000;
export const MAX_AGE_HOURS = 12;

export function plausibleClientTime(clientIso, receiptIso, { notBefore = null, maxAgeHours = MAX_AGE_HOURS } = {}) {
  if (!clientIso) return null;
  const c = Date.parse(String(clientIso));
  const r = Date.parse(String(receiptIso));
  if (!Number.isFinite(c) || !Number.isFinite(r)) return null;
  if (c > r + SKEW_MS) return null;
  if (c < r - maxAgeHours * 3600 * 1000) return null;
  if (notBefore) {
    const nb = Date.parse(String(notBefore));
    if (Number.isFinite(nb) && c < nb) return null;
  }
  return new Date(Math.min(c, r)).toISOString();
}

/* THE FLOOR FOR A DEPARTURE IS THE ROUTE'S FIRST APPROVAL, NOT ITS LATEST (OS1 review S3).
 *
 * `routes.approved_at` is rewritten by every commit of the day, including an AUTO_APPLIED repair
 * and REVIEW REPAIR (day-commit.mjs). A driver who left with no signal at 7:30, on a day that was
 * re-approved at 8:15 and synced at 8:45, had his 7:30 refused as "before the route existed" and
 * was paid from 8:45. The route existed from the first commit that sent it, so that is the floor:
 * the earliest COMMITTED plan_commits row whose committed state carries this route, or the route's
 * own approved_at when that is earlier (a row from before plan_commits, or a fixture). Null only
 * when neither is known, which leaves the other plausibility checks in force. */
export async function routeFirstApprovedAt(db, route) {
  if (!route) return null;
  const known = [];
  if (route.approved_at && Number.isFinite(Date.parse(String(route.approved_at)))) known.push(String(route.approved_at));
  if (route.id && route.route_date) {
    const row = await db.prepare(
      `SELECT MIN(created_at) AS at FROM plan_commits
        WHERE delivery_date = ? AND status = 'COMMITTED' AND instr(committed_state_json, ?) > 0`
    ).bind(route.route_date, '"route_id":' + JSON.stringify(String(route.id))).first().catch(() => null);
    if (row && row.at && Number.isFinite(Date.parse(String(row.at)))) known.push(String(row.at));
  }
  if (!known.length) return null;
  return known.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}
