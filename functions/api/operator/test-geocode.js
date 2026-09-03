/* FIXTURE COORDINATES, TEST CONTROLS ONLY (5.0H.49).
 *
 * A laptop has never paid a geocoder, so fixture orders have no position and the
 * map correctly refuses to draw them. Production days do have coordinates — so a
 * visual matrix that could only ever photograph the empty map would be proving
 * the wrong thing.
 *
 * This writes fabricated positions into the same columns a real geocode fills,
 * so the map then runs its ordinary path with no test header and no special
 * case. Deterministic, clustered in one small area, and never a claim about
 * where anything actually is.
 *
 * It does not exist in production: HSF_TEST_CONTROLS is absent there, and this
 * returns 404 rather than an error, because an endpoint that is not deployed
 * should look like an endpoint that is not there.
 */

import { handler, ok, notFound, badRequest, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';

function scatter(seed) {
  let h = 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
  return { lat: 34.15 + ((h % 1200) / 10000), lng: -84.50 - (((h >> 11) % 1200) / 10000) };
}

export const onRequestPost = handler(async (context) => {
  if (!testControlsEnabled(context.env)) return notFound();
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const body = (await readJson(context.request)) || {};
  /* INTAKE HEARTBEAT, so a fixture can photograph "caught up" (5.0H.49B).
   *
   * A database nobody has ever polled correctly reports that orders are not
   * reaching the app — true about a laptop, meaningless about HSF, and the
   * exact false alarm that cost a session in 5.0H.48. A visual scenario called
   * "caught up" has to actually BE caught up, so the fixture establishes the
   * heartbeat the same way it establishes orders and drivers. Leaving it out is
   * how the BROKEN INTAKE state is photographed. */
  if (body.intake === 'HEALTHY') {
    await db.prepare(
      `UPDATE order_sources SET last_poll_at = ?, last_success_at = ?,
                                last_error = NULL, last_error_at = NULL`
    ).bind(new Date().toISOString(), new Date().toISOString()).run().catch(() => {});
    /* The obligation engine has already written "this source has never synced"
       rows. Marking the sources healthy does not retract them, so the fixture
       closes them the way the bridge running successfully would. */
    await db.prepare(
      `UPDATE operator_obligations SET completed_at = ?
        WHERE completed_at IS NULL AND type = 'SOURCE_STALLED'`
    ).bind(new Date().toISOString()).run().catch(() => {});
    return ok({ intake: 'HEALTHY' });
  }
  if (body.intake === 'BROKEN') {
    await db.prepare(
      `UPDATE order_sources SET last_poll_at = ?, last_success_at = ?,
                                last_error = ?, last_error_at = ?`
    ).bind(new Date(Date.now() - 4 * 86400000).toISOString(),
           new Date(Date.now() - 4 * 86400000).toISOString(),
           'The sheet could not be read.', new Date().toISOString()).run().catch(() => {});
    return ok({ intake: 'BROKEN' });
  }

  const ids = Array.isArray(body.order_ids) ? body.order_ids.filter(Boolean) : [];
  if (!ids.length) return badRequest('Which orders?');

  for (const id of ids) {
    const p = scatter(id);
    await db.prepare(
      `UPDATE orders SET geocode_lat = ?, geocode_lng = ?, geocode_status = 'OK',
                         geocode_checked_at = ? WHERE id = ?`
    ).bind(p.lat, p.lng, new Date().toISOString(), id).run();
  }
  const barn = scatter('THE BARN');
  await db.prepare(
    `UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'OK'
      WHERE is_home_base = 1`).bind(barn.lat, barn.lng).run();

  return ok({ placed: ids.length });
});
