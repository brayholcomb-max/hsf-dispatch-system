/* /api/operator/day-packet — THE DAY'S DRIVER TEXTS AND LYLE'S DAY, AS DRAFTS (day-packet-1).
 *
 *   GET ?date=YYYY-MM-DD
 *       The packet for the day as sent: one draft per driver (first name, barn time, loads,
 *       return, gear, the app), Lyle's day, and the timeline, each driver's blockers first.
 *       `fingerprint` names exactly the inputs it was built from.
 *
 *   GET ?date=YYYY-MM-DD&basis=<fingerprint>
 *       The same, plus `given_is_current`: whether a packet built earlier from <fingerprint> still
 *       describes the day. Any change to the routes, the orders, the hours, a truck, a phone's
 *       verdict or the day after it was sent makes it false.
 *
 * Read-only. Writes nothing, sends nothing. See functions/_lib/day-packet.mjs. */
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dayPacketFacts, buildDayPacket } from '../../_lib/day-packet.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');
  const facts = await dayPacketFacts(db, date, { env: context.env, requestUrl: context.request.url });
  const packet = buildDayPacket(facts);
  const given = url.searchParams.get('basis');
  return ok({ ...packet, given_basis: given || null,
    given_is_current: given ? given === packet.fingerprint && packet.status === 'CURRENT' : null });
});
