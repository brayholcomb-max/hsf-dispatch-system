/* WHO ACTUALLY DELIVERED THIS ORDER? (P5A, 2026-09-20)
 *
 * THE REPORT. The owner opened old orders and could not tell which driver had delivered them. He
 * was right: the order detail screen selected the stop, the route id, the route date and the
 * route version — and never joined `drivers` at all. The answer existed in the database and
 * appeared on no screen.
 *
 * THE SOURCE, AND WHY IT NEEDED NO NEW COLUMN. A completion event is attached to a route STOP; a
 * stop belongs to one ROUTE for ever; a route belongs to one DRIVER for ever. Nothing in HSF
 * updates `routes.driver_id`, and nothing moves a `route_stop` between routes — reassigning work
 * creates a NEW stop on a NEW route and the old one is cancelled. So the chain
 *
 *     completion event -> route_stop -> route -> driver
 *
 * is already immutable historical truth, and survives replanning, re-approval, route versions and
 * archiving by construction. Adding a `completed_by_driver_id` column would have been a second,
 * weaker copy of a fact HSF already holds — and a second copy is how two screens start disagreeing
 * about who delivered somebody's firewood.
 *
 * THREE ANSWERS, AND THE DIFFERENCE BETWEEN THEM IS THE POINT:
 *
 *   CONFIRMED_IN_APP  a driver's own phone reported DELIVERED or COMPLETE for that stop. This is
 *                     evidence that this person did the work.
 *   ASSIGNED_ONLY     the order sat on somebody's route and the app never saw a completion. The
 *                     day ran off the app, or the stop was closed out by hand. It says who was
 *                     MEANT to deliver it, which is not the same claim, and it never says
 *                     "delivered by".
 *   UNKNOWN           no route stop at all, or two different drivers hold completion events for
 *                     the same order. HSF does not guess between them.
 *
 * Production on 2026-09-20: of 16 completed orders, 9 CONFIRMED_IN_APP, 6 ASSIGNED_ONLY (the
 * off-app days), 1 UNKNOWN, 0 ambiguous.
 */

export const BASIS = {
  CONFIRMED: 'CONFIRMED_IN_APP',
  ASSIGNED: 'ASSIGNED_ONLY',
  UNKNOWN: 'UNKNOWN'
};

const DELIVERY_EVENTS = ['DELIVERED', 'COMPLETE'];

/* ONE ORDER, SPLIT BY THE OPERATOR ACROSS DRIVERS (split-order-1). Two drivers holding completion events is then
   not a contradiction: it is what he decided. The order is credited ONCE, to the driver of the part that collected
   (the review is asked there, and the money is taken there), and every driver who carried a part is named. Rows
   are the proof rows of one order, each with `split` and `collects` (1/0) from its stops' snapshots. */
function splitAttribution(rows) {
  if (!rows.length || !rows.every((r) => Number(r.split) === 1)) return null;
  const payer = rows.filter((r) => Number(r.collects) === 1);
  if (payer.length !== 1 || !payer[0].driver_id) return null;
  const p = payer[0];
  return { driver_id: p.driver_id, driver_name: p.driver_name || null, basis: BASIS.CONFIRMED,
    delivered_at: p.first_client_at || p.first_server_at || null, route_date: p.route_date || null,
    split: true, drivers: rows.map((r) => ({ driver_id: r.driver_id, driver_name: r.driver_name || null })) };
}
const SPLIT_COLS = `MAX(CASE WHEN json_valid(s.operational_snapshot_json)
                         AND json_extract(s.operational_snapshot_json, '$.visit.split') IN (1, 'true') THEN 1 ELSE 0 END) AS split,
            MAX(CASE WHEN json_valid(s.operational_snapshot_json)
                         AND json_extract(s.operational_snapshot_json, '$.visit.final') IN (1, 'true') THEN 1 ELSE 0 END) AS collects`;

/* The words a screen shows. Deliberately different sentences, because they are different claims. */
export function deliveredByWords(attribution) {
  if (attribution && attribution.split && Array.isArray(attribution.drivers) && attribution.drivers.length > 1) {
    return { label: 'Delivered by', value: attribution.drivers.map((d) => d.driver_name || 'a driver').join(' and '),
      note: 'Split between drivers. ' + String(attribution.driver_name || 'The driver who collected').split(' ')[0] +
        ' collected the payment and gets the review credit.' };
  }
  if (!attribution || attribution.basis === BASIS.UNKNOWN || !attribution.driver_name) {
    return { label: 'Delivered by', value: 'Not recorded',
      note: 'HSF has no record of who delivered this one.' };
  }
  if (attribution.basis === BASIS.ASSIGNED) {
    return { label: 'Assigned to', value: attribution.driver_name,
      note: 'This was on ' + String(attribution.driver_name).split(' ')[0] +
        '’s route. The app never saw the delivery recorded, so this is who was meant to ' +
        'take it rather than proof that they did.' };
  }
  return { label: 'Delivered by', value: attribution.driver_name, note: null };
}

/* ONE ORDER. Returns { driver_id, driver_name, basis, delivered_at, route_date }. */
export async function deliveredBy(db, orderId) {
  if (!orderId) return { driver_id: null, driver_name: null, basis: BASIS.UNKNOWN, delivered_at: null };

  /* Completion evidence first, and every driver that holds any — so two of them is detected as
     ambiguity rather than resolved by whichever row sorted first. */
  const { results: proof = [] } = await db.prepare(
    `SELECT r.driver_id, d.display_name AS driver_name, r.route_date,
            MIN(c.client_created_at) AS first_client_at,
            MIN(c.server_received_at) AS first_server_at, ${SPLIT_COLS}
       FROM completion_events c
       JOIN route_stops s ON s.id = c.route_stop_id
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.order_id = ?
        AND c.event_type IN (${DELIVERY_EVENTS.map(() => '?').join(',')})
      GROUP BY r.driver_id, d.display_name, r.route_date`
  ).bind(orderId, ...DELIVERY_EVENTS).all().catch(() => ({ results: [] }));

  if (proof.length === 1 && proof[0].driver_id) {
    const p = proof[0];
    return {
      driver_id: p.driver_id, driver_name: p.driver_name || null,
      basis: BASIS.CONFIRMED,
      /* The phone's own stamp when it has one: the server's receipt is when the signal came back,
         which on a barn day is not when the wood went down. */
      delivered_at: p.first_client_at || p.first_server_at || null,
      route_date: p.route_date || null
    };
  }
  /* TWO DRIVERS WITH COMPLETION EVENTS FOR ONE ORDER is not something to average. It is a real
     contradiction and it is reported as unknown, with both named for a person to settle. */
  if (proof.length > 1) {
    const split = splitAttribution(proof);
    if (split) return split;
    return { driver_id: null, driver_name: null, basis: BASIS.UNKNOWN, delivered_at: null,
      conflict: proof.map((p) => ({ driver_id: p.driver_id, driver_name: p.driver_name })) };
  }

  /* No completion event. Was it at least on somebody's route? That is a weaker claim and is
     labelled as one. */
  const { results: stops = [] } = await db.prepare(
    `SELECT r.driver_id, d.display_name AS driver_name, r.route_date
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.order_id = ? AND s.status != 'CANCELED' AND r.status != 'CANCELED'
      GROUP BY r.driver_id, d.display_name, r.route_date`
  ).bind(orderId).all().catch(() => ({ results: [] }));

  if (stops.length === 1 && stops[0].driver_id) {
    return { driver_id: stops[0].driver_id, driver_name: stops[0].driver_name || null,
      basis: BASIS.ASSIGNED, delivered_at: null, route_date: stops[0].route_date || null };
  }
  return { driver_id: null, driver_name: null, basis: BASIS.UNKNOWN, delivered_at: null };
}

/* MANY ORDERS AT ONCE, for a list screen. Same rules, three queries instead of three per row. */
export async function deliveredByMany(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');

  const { results: proof = [] } = await db.prepare(
    `SELECT s.order_id, r.driver_id, d.display_name AS driver_name, r.route_date,
            MIN(c.client_created_at) AS first_client_at, MIN(c.server_received_at) AS first_server_at, ${SPLIT_COLS}
       FROM completion_events c
       JOIN route_stops s ON s.id = c.route_stop_id
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.order_id IN (${marks})
        AND c.event_type IN (${DELIVERY_EVENTS.map(() => '?').join(',')})
      GROUP BY s.order_id, r.driver_id, d.display_name, r.route_date`
  ).bind(...ids, ...DELIVERY_EVENTS).all().catch(() => ({ results: [] }));

  const byOrder = new Map();
  for (const p of proof) {
    if (!byOrder.has(p.order_id)) byOrder.set(p.order_id, []);
    byOrder.get(p.order_id).push(p);
  }
  for (const [orderId, rows] of byOrder) {
    if (rows.length === 1 && rows[0].driver_id) {
      out.set(orderId, { driver_id: rows[0].driver_id, driver_name: rows[0].driver_name || null,
        basis: BASIS.CONFIRMED,
        delivered_at: rows[0].first_client_at || rows[0].first_server_at || null,
        route_date: rows[0].route_date || null });
    } else {
      out.set(orderId, splitAttribution(rows) || { driver_id: null, driver_name: null, basis: BASIS.UNKNOWN, delivered_at: null,
        conflict: rows.map((p) => ({ driver_id: p.driver_id, driver_name: p.driver_name })) });
    }
  }

  const rest = ids.filter((id) => !out.has(id));
  if (rest.length) {
    const m2 = rest.map(() => '?').join(',');
    const { results: stops = [] } = await db.prepare(
      `SELECT s.order_id, r.driver_id, d.display_name AS driver_name, r.route_date
         FROM route_stops s
         JOIN routes r ON r.id = s.route_id
         LEFT JOIN drivers d ON d.id = r.driver_id
        WHERE s.order_id IN (${m2}) AND s.status != 'CANCELED' AND r.status != 'CANCELED'
        GROUP BY s.order_id, r.driver_id, d.display_name, r.route_date`
    ).bind(...rest).all().catch(() => ({ results: [] }));
    const byOrder2 = new Map();
    for (const s of stops) {
      if (!byOrder2.has(s.order_id)) byOrder2.set(s.order_id, []);
      byOrder2.get(s.order_id).push(s);
    }
    for (const id of rest) {
      const rows = byOrder2.get(id) || [];
      out.set(id, rows.length === 1 && rows[0].driver_id
        ? { driver_id: rows[0].driver_id, driver_name: rows[0].driver_name || null,
            basis: BASIS.ASSIGNED, delivered_at: null, route_date: rows[0].route_date || null }
        : { driver_id: null, driver_name: null, basis: BASIS.UNKNOWN, delivered_at: null });
    }
  }
  return out;
}
