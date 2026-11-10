/* /api/operator/location-status — WHICH DRIVERS SHARE LOCATION THE WAY HSF NEEDS (location-status-1, owner 2026-11-10).
 *
 *   GET   one row per active driving driver: his paired phones, the newest answer his phone gave about location
 *         (native iPhone app or web app; Always / While Using / off; Precise or approximate; Location Services; Low
 *         Power; when), when HSF last heard a position from him and from which app, how many positions in the last
 *         7 days, and one verdict: GOOD, NEEDS_ALWAYS, NEEDS_PRECISE, DENIED, WEB_ONLY, UNCONFIRMED, NO_DATA, with the
 *         same thing in plain words. Worst first. functions/_lib/location-status.mjs says what each verdict means.
 *
 * READ-ONLY: SELECT statements only. No audit row, no insert, no planner (unlike TODAY, whose GET plans). It never
 * returns a position: no latitude or longitude is read. Nothing here sends anything to anybody. */
import { handler, ok } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { locationStatus } from '../../_lib/location-status.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  return ok(await locationStatus(db));
});
