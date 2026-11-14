/* /api/operator/trip-charge (trip-charge-1, owner Bray 2026-11-13)

   GET ?address=...   the drive from the barn to a typed address, the trip charge it carries (or that delivery is
                      free), and the Junior / Sophomore / Freshman / Senior totals with it. For Lyle on the phone with
                      somebody who has not ordered yet. READS ONLY: no order, no quote, no audit row. The one write is
                      the road lookup's own (its cached leg and its usage-meter row, which holds no address).

   The road and the fee are /api/operator/distance's, through the same functions (see _lib/trip-charge.mjs). Google
   bills each NEW address: an address already looked up is answered from the cache, and this screen buys at most
   TRIP_LOOKUPS_PER_HOUR / _PER_DAY new ones (tripLookupBusy).

   Test controls (HSF_TEST_CONTROLS only, exactly as /distance): X-HSF-Test-Road-Minutes / -Miles state the road;
   X-HSF-Test-Road: 1 asks for the synthetic matrix. */

import { handler, ok, badRequest, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { computeTravelMatrix, cachedMatrixFor, bucketForMode } from '../../_lib/geo-adapter.mjs';
import { homeBasePoint } from '../../_lib/home-base.mjs';
import { roadFromBarn } from '../../_lib/long-distance.mjs';
import { readPolicy } from '../../_lib/delivery-fee-policy.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { tripChargeAnswer, tripLookupBusy, TRIP_SCREEN, MAX_ADDRESS_LENGTH } from '../../_lib/trip-charge.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const address = String(url.searchParams.get('address') || '').replace(/\s+/g, ' ').trim();
  if (!address) return badRequest('Type an address.');
  if (address.length > MAX_ADDRESS_LENGTH) return badRequest('That is longer than an address. Type just the street, town and ZIP.');

  const controls = testControlsEnabled(context.env);
  const h = (k) => (controls ? context.request.headers.get(k) : null);
  const statedMinutes = h('X-HSF-Test-Road-Minutes');
  const statedMiles = h('X-HSF-Test-Road-Miles');
  const synthetic = h('X-HSF-Test-Road') === '1';

  let road;
  if (statedMinutes !== null && Number(statedMinutes) > 0) {
    road = { available: true, minutes: Number(statedMinutes),
      miles: statedMiles === null ? null : Number(statedMiles), basis: 'STATED_BY_TEST_CONTROL' };
  } else {
    /* A NEW ADDRESS PAST THE LIMIT IS NOT BOUGHT; one already on file still answers (free). */
    const busy = synthetic ? { busy: false } : await tripLookupBusy(context.env, db);
    let cached = false;
    if (busy.busy) {
      const home = await homeBasePoint(db);
      const have = home ? await cachedMatrixFor(db, [home, { address }], bucketForMode('ROAD_NETWORK')).catch(() => null) : null;
      cached = !!(have && have.ok);
    }
    road = busy.busy && !cached
      ? { available: false, reason: 'RATE_LIMITED', window: busy.window }
      : await roadFromBarn(context.env, db, address, {
        computeTravelMatrix: (env, d, points, opts) => computeTravelMatrix(env, d, points, { ...opts, screen: TRIP_SCREEN }),
        homeBasePoint, syntheticRoad: synthetic });
  }

  const [policy, std, wood] = await Promise.all([readPolicy(db), getActiveStandards(db), woodContext(db)]);
  const woodType = wood.dayWood(null);
  return ok(tripChargeAnswer({ address, road, policy, std, woodType }));
});
