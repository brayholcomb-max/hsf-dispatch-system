/* /api/driver/phone-ready — can this phone actually do Saturday?
 *
 * WHY THIS EXISTS. The Driver app could already say "my offline files are
 * present". That is a different and much weaker question than the one that
 * matters at 7am at the barn with no signal: is the business state needed to
 * run the assigned route usable from a cold start on this phone?
 *
 * On 5 September nobody could have answered that about Conrad's phone, because
 * nothing ever asked and nothing was ever recorded. The receipt this endpoint
 * stores is so Harlan can be told on Friday evening rather than finding out on
 * Saturday morning.
 *
 * DELIBERATELY NON-PII. No customer name, address, phone number, message text,
 * route geometry or location sample is accepted or stored. The route is
 * identified by its id and version, which the server already gave the phone.
 * Anything else in the body is dropped by the allow-list below rather than
 * trusted — the same rule the checkpoint endpoint uses, for the same reason.
 *
 *   POST { for_date?, app_build, cache_generation, verdict, reason_codes[],
 *          sw_controlling, cache_complete, storage_persisted, storage_probe,
 *          queue_probe, queue_corrupt, identity_ok,
 *          route_id, route_version, local_route_id, local_route_version,
 *          stop_count_server, stop_count_local, truck_matches,
 *          unsent_events, dead_events,
 *          location: { provider, permission, precision, services, low_power, error } }
 *   GET  → this phone's most recent receipt
 */

import { handler, ok, badRequest, unauthorized, forbidden, readJson, requireDb }
  from '../../_lib/http.mjs';
import { driverGuard } from '../../_lib/auth.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { recordLocationPermission } from '../../_lib/location-permission.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';

const VERDICTS = new Set(['READY', 'NOT_READY', 'UNKNOWN']);

/* Short codes only. A reason is a thing the Operator screen can turn into one
   sentence and one action — never free text, which is how a customer name
   would eventually end up in here. */
export const READY_REASONS = [
  'NO_SERVICE_WORKER', 'CACHE_INCOMPLETE', 'MIXED_GENERATION',
  'STORAGE_NOT_PERSISTED', 'STORAGE_PROBE_FAILED', 'QUEUE_PROBE_FAILED',
  'QUEUE_CORRUPT', 'NOT_PAIRED', 'REVOKED',
  'NO_ROUTE_ON_SERVER', 'ROUTE_NOT_DOWNLOADED', 'ROUTE_VERSION_STALE',
  'STOP_COUNT_MISMATCH', 'TRUCK_MISMATCH', 'ROUTE_DATE_WRONG',
  'UNSENT_WORK', 'DEAD_EVENTS',
  /* The driver has not ticked his own wheelbarrow, strap and blower or broom for this date
     (owner 2026-10-14). A rider like STORAGE_NOT_PERSISTED: stored, never a verdict. */
  'GEAR_NOT_CONFIRMED'
];
const REASON_SET = new Set(READY_REASONS);

const bit = (v) => (v === true || v === 1 || v === '1' ? 1 : (v === false || v === 0 || v === '0' ? 0 : null));
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const str = (v, max = 64) => {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return s ? s.slice(0, max) : null;
};

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const verdict = String(body.verdict || '').toUpperCase().trim();
  if (!VERDICTS.has(verdict)) {
    return badRequest('verdict must be one of ' + [...VERDICTS].join(', '));
  }

  /* Unknown reason codes are dropped rather than stored. A code this server has
     never heard of cannot be turned into a sentence for Harlan, and letting it
     through is how free text gets in. */
  const reasons = Array.isArray(body.reason_codes)
    ? [...new Set(body.reason_codes.map((r) => String(r).toUpperCase().trim())
        .filter((r) => REASON_SET.has(r)))]
    : [];

  const ts = nowIso();
  const id = newId('rdy');
  await db.prepare(
    `INSERT INTO device_readiness
       (id, driver_id, device_id, checked_at, for_date, app_build, cache_generation,
        verdict, reason_codes,
        sw_controlling, cache_complete, storage_persisted, storage_probe,
        queue_probe, queue_corrupt, identity_ok,
        route_id, route_version, local_route_id, local_route_version,
        stop_count_server, stop_count_local, truck_matches,
        unsent_events, dead_events, created_at,
        route_ready, route_on_server)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    id, who.driverId, who.deviceId || null, ts,
    str(body.for_date, 10) || businessToday(),
    str(body.app_build), str(body.cache_generation),
    verdict, JSON.stringify(reasons),
    bit(body.sw_controlling), bit(body.cache_complete), bit(body.storage_persisted),
    bit(body.storage_probe), bit(body.queue_probe), bit(body.queue_corrupt),
    bit(body.identity_ok),
    str(body.route_id, 40), num(body.route_version),
    str(body.local_route_id, 40), num(body.local_route_version),
    num(body.stop_count_server), num(body.stop_count_local), bit(body.truck_matches),
    num(body.unsent_events), num(body.dead_events), ts,
    /* Route truth beside the verdict (5.0H.81): does the phone hold a route
       for the day, and what did the server say — ROUTE, DRAFT, NONE, UNKNOWN. */
    body.route_ready === undefined || body.route_ready === null ? null : bit(body.route_ready),
    ['ROUTE', 'DRAFT', 'NONE', 'UNKNOWN'].indexOf(String(body.route_on_server || '').toUpperCase()) === -1
      ? null : String(body.route_on_server).toUpperCase()
  ).run();

  /* WHAT THE PHONE IS ALLOWED TO DO WITH LOCATION (release-c location). Sent with the check, stored on its
     own (location-permission.mjs) and only when it changed. Never part of the verdict. */
  let location = null;
  if (body.location && typeof body.location === 'object') {
    const res = await recordLocationPermission(db, { driverId: who.driverId, deviceId: who.deviceId || null,
      report: body.location }).catch(() => null);
    location = res ? res.state : null;
    if (res && res.changed) eventsInBackground(context, db);
  }

  return ok({ recorded: true, readiness_id: id, checked_at: ts, verdict, reason_codes: reasons, location });
});

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const who = await driverGuard(context, db);
  if (who.error === 'UNAUTHORIZED') return unauthorized(who.message);
  if (who.error) return forbidden(who.message);

  const row = await db.prepare(
    `SELECT * FROM device_readiness WHERE driver_id = ?
      ORDER BY checked_at DESC LIMIT 1`
  ).bind(who.driverId).first();

  if (!row) return ok({ readiness: null });
  let reasons = [];
  try { reasons = JSON.parse(row.reason_codes || '[]'); } catch { reasons = []; }
  return ok({ readiness: { ...row, reason_codes: reasons } });
});
