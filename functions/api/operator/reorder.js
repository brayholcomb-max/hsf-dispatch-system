/* /api/operator/reorder — EARLIER and LATER, one tap each.

   Pass 5.0H.19, Part 7. Assignment answers WHO. This answers WHEN, and it is
   deliberately a separate, later, smaller decision: 5.0H.15 removed the numeric
   "Where on the route?" prompt from assignment precisely because deciding a
   position before you have finished deciding the driver is answering the second
   question first. The prompt went; the controls that replace it were never
   built, and the assignment endpoint has been telling the Operator to "change
   the order with EARLIER and LATER" for three passes with nothing behind it.

   WHY IT IS A SWAP AND NOT A DRAG. A drag on a phone, in a barn, with gloves
   on, is a way to move the wrong customer. Two large buttons cannot.

   WHAT IT PROTECTS:

     DRAFT ONLY. An approved route has been sent to a driver's phone; its order
     changes through the whole-day replan, not here.

     ONE TRANSACTION. Two stops swap sequence numbers in a single batch, so the
     day never has two customers claiming one position.

     STALE WRITES ARE REFUSED. `expected_version` is the route version the
     Operator's screen was drawn from. A second phone that moved something first
     wins, and this one is told to reload rather than writing over it.

     POST { stop_id, direction: 'EARLIER' | 'LATER', expected_version? } */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const stopId = String(body.stop_id || '').trim();
  const direction = String(body.direction || '').trim().toUpperCase();
  if (!stopId) return badRequest('stop_id is required');
  if (direction !== 'EARLIER' && direction !== 'LATER') {
    return badRequest('direction must be EARLIER or LATER', { moved: false });
  }

  const stop = await db.prepare(
    `SELECT s.id, s.route_id, s.order_id, s.stop_sequence, s.status,
            r.status AS route_status, r.version AS route_version, r.route_date,
            r.driver_id, o.customer_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE s.id = ?`
  ).bind(stopId).first();
  if (!stop) return notFound('No such stop');

  if (stop.route_status === 'APPROVED') {
    return badRequest('That day has already been approved and sent. Changing the ' +
      'order of an approved route goes through the whole-day replan, so the ' +
      'driver\'s phone and this screen cannot disagree.',
      { moved: false, route_status: stop.route_status });
  }

  /* An omitted expected_version is not a licence to overwrite: the batch below
     still compare-and-swaps against the version read a moment ago, so a device
     that changed the route in between loses. Sending it simply makes the
     refusal happen earlier and with a better message. */
  if (body.expected_version !== undefined && body.expected_version !== null &&
      Number(body.expected_version) !== Number(stop.route_version)) {
    return badRequest('Somebody else changed this day while you were looking at it. ' +
      'Pull the latest before moving anything. Nothing was changed.',
      { moved: false, reload_required: true,
        current_version: Number(stop.route_version) });
  }

  /* The neighbour to swap with, in the direction asked for. Ordering by the
     stored sequence rather than by rowid, because the sequence is what the
     Operator is looking at. */
  const neighbour = await db.prepare(
    direction === 'EARLIER'
      ? `SELECT id, stop_sequence FROM route_stops
          WHERE route_id = ? AND status != 'CANCELED' AND stop_sequence < ?
          ORDER BY stop_sequence DESC LIMIT 1`
      : `SELECT id, stop_sequence FROM route_stops
          WHERE route_id = ? AND status != 'CANCELED' AND stop_sequence > ?
          ORDER BY stop_sequence ASC LIMIT 1`
  ).bind(stop.route_id, Number(stop.stop_sequence)).first();

  if (!neighbour) {
    /* Not an error: the customer is already first or last, and saying so is
       more useful than a refusal that looks like a failure. */
    return ok({
      moved: false, at_end: true,
      note: stop.customer_name + ' is already ' +
        (direction === 'EARLIER' ? 'first' : 'last') + ' on this route.'
    });
  }

  const ts = nowIso();
  const mine = Number(stop.stop_sequence);
  const theirs = Number(neighbour.stop_sequence);

  /* THE SWAP, IN ONE BATCH.

     A unique index on (route_id, stop_sequence) would make a naive two-update
     swap fail halfway; there is none today, but writing it through a parking
     value costs nothing and means this stays correct if one is ever added. The
     route version moves in the same batch, so a second Operator holding the old
     version is refused above rather than overwriting this. */
  const PARK = -1;
  try {
    /* THE GUARD IS IN THE BATCH, NOT BEFORE IT (5.0H.19).

       The approved-route check and the version check above are READS. Between
       them and these writes another device can approve the day, and the writes
       would land on a route already downloaded to a driver's phone. Every
       statement below is conditioned on the route still being the DRAFT at the
       version this request was built from, so the losing writer changes nothing
       at all rather than changing half of something. */
    const guard = `AND EXISTS (SELECT 1 FROM routes g WHERE g.id = ?
                                 AND g.status != 'APPROVED' AND g.version = ?)`;
    const res = await db.batch([
      db.prepare(`UPDATE route_stops SET stop_sequence = ?, updated_at = ?
                   WHERE id = ? ${guard}`)
        .bind(PARK, ts, stop.id, stop.route_id, Number(stop.route_version)),
      db.prepare(`UPDATE route_stops SET stop_sequence = ?, updated_at = ?
                   WHERE id = ? ${guard}`)
        .bind(mine, ts, neighbour.id, stop.route_id, Number(stop.route_version)),
      db.prepare(`UPDATE route_stops SET stop_sequence = ?, updated_at = ?
                   WHERE id = ? ${guard}`)
        .bind(theirs, ts, stop.id, stop.route_id, Number(stop.route_version)),
      db.prepare(`UPDATE routes SET version = version + 1, updated_at = ?
                   WHERE id = ? AND status != 'APPROVED' AND version = ?`)
        .bind(ts, stop.route_id, Number(stop.route_version)),
      /* The audit row is conditioned on the same guard. Written
         unconditionally, it recorded a reorder that the CAS had just refused —
         an audit trail describing a change that did not happen is worse than
         none, because somebody will believe it. */
      db.prepare(
        `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type,
                                entity_id, before_json, after_json, created_at)
         SELECT ?, 'OPERATOR', ?, 'DRAFT_STOP_REORDERED', 'route_stop', ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM routes g WHERE g.id = ?
                          AND g.status != 'APPROVED')`
      ).bind(newId('aud'), (actor && actor.identity) || 'operator', stop.id,
        JSON.stringify({ stop_sequence: mine }),
        JSON.stringify({ stop_sequence: theirs, direction, route_id: stop.route_id }),
        ts, stop.route_id)
    ]);
    /* VERIFY THE OUTCOME, DO NOT TRUST THE METADATA.

       Two wrong answers were possible here. Defaulting a missing `changes` to
       success reported an unknown outcome as a completed move; and this D1
       driver reports `meta.changes` CUMULATIVELY across a batch, so a
       per-statement assertion of "exactly one row" is not a statement about
       this runtime at all — it read 2,2,2,2 for a correct swap.

       So the batch is followed by a read. The version must have advanced and
       the two stops must actually hold each other's positions. That is the
       thing the caller is about to be told happened, checked rather than
       inferred. */
    const check = await db.prepare(
      `SELECT (SELECT version FROM routes WHERE id = ?) AS v,
              (SELECT stop_sequence FROM route_stops WHERE id = ?) AS mine,
              (SELECT stop_sequence FROM route_stops WHERE id = ?) AS theirs`
    ).bind(stop.route_id, stop.id, neighbour.id).first();

    const landed = check &&
      Number(check.v) === Number(stop.route_version) + 1 &&
      Number(check.mine) === theirs &&
      Number(check.theirs) === mine;

    if (!landed) {
      return badRequest('Somebody else changed this day while you were looking at ' +
        'it — it may have been approved and sent. Nothing was changed here; ' +
        'pull the latest and look before trying again.',
        { moved: false, reload_required: true });
    }
  } catch (err) {
    return badRequest('That move could not be saved. Nothing was changed — the ' +
      'route is in the order you were looking at.',
      { moved: false, detail: String((err && err.message) || err) });
  }

  /* Hand back the whole new order, so the screen redraws from the server rather
     than from its own guess about what the tap did. */
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.stop_sequence, o.customer_name, o.time_commitment
       FROM route_stops s JOIN orders o ON o.id = s.order_id
      WHERE s.route_id = ? AND s.status != 'CANCELED'
      ORDER BY s.stop_sequence ASC`
  ).bind(stop.route_id).all();

  const route = await db.prepare(
    `SELECT version FROM routes WHERE id = ?`).bind(stop.route_id).first();

  return ok({
    moved: true,
    route_id: stop.route_id,
    driver_id: stop.driver_id,
    route_version: route ? Number(route.version) : null,
    from: mine, to: theirs,
    note: stop.customer_name + ' moved ' + (direction === 'EARLIER' ? 'earlier' : 'later') +
      ' — now stop ' + theirs + ' of ' + stops.length + '.',
    /* UNDO is the opposite tap, named so the screen does not have to invent it. */
    undo: { stop_id: stop.id, direction: direction === 'EARLIER' ? 'LATER' : 'EARLIER' },
    stops: stops.map((s) => ({
      stop_id: s.id, order_id: s.order_id, stop_sequence: Number(s.stop_sequence),
      customer_name: s.customer_name, time_commitment: s.time_commitment || null })),
    stop_order_note: 'CAPACITY AND WORKLOAD SUGGESTION, NOT ROAD ORDER'
  });
});
