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
