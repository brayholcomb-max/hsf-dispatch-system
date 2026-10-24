/* /api/operator/suggest-reassignment — repair the part of the day that broke.

   Pass 5.0H.20, Parts 11 and 12. A driver saying no at eight in the morning is
   the most common thing that goes wrong on a Saturday, and until now the system
   said "Lowell is no longer available" and left Harlan to work out the rest: who
   was carrying what, whose truck could take it, whether it caused a barn
   reload, and whether anybody had been promised a time.

   THE RULE THAT MAKES THIS USEFUL RATHER THAN ALARMING:

     MINIMUM NECESSARY CHANGE. The best plan at 7am is not automatically a whole
     new plan at 8am. Everybody who is still driving keeps their customers and
     keeps their order. Only the orphaned work moves. A repair Harlan cannot read
     in five seconds is a repair he will not trust, and a system that reshuffles
     five drivers because one cancelled has taken a small problem and made it a
     morning's work.

     IT IS A SUGGESTION, NOT AN ACT. This returns a proposal. Nothing is written
     until the Operator applies it, and applying it writes a DRAFT — never an
     approval, never a message to anybody.

     IT RESPECTS EVERY RULE THE DAY ALREADY HAS. Availability, a
     connected phone, evidenced capacity, barn reloads, promised times. An
     orphan it cannot place honestly comes back unplaced with the money on it,
     rather than being pushed somewhere that does not fit.

     GET  ?date=YYYY-MM-DD                  → what is orphaned, and the proposal
     POST { date, apply: true, write_key }  → write the proposal into the draft */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, auditStatement } from '../../_lib/db.mjs';
import { getActiveStandards, forWood } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { trucksByDriver, planningCapacityOf } from '../../_lib/trucks.mjs';
import { DRIVES_SQL_BARE } from '../../_lib/roles.mjs';
import { defaultAssumptions, juniorEquivalent, serviceMinutesForItems }
  from '../../_lib/optimizer/adapter.mjs';
import { packLoads } from '../../_lib/loads.mjs';
import { checkCommitments } from '../../_lib/commitments.mjs';
import { draftRouteRow } from '../../_lib/route-row.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* Everything both the read and the write need, computed once. */
async function buildRepair(db, date) {
  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  const { results: placed = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.stop_sequence, s.status AS stop_status,
            r.id AS route_id, r.driver_id, r.status AS route_status,
            o.customer_name, o.package, o.custom_pieces, o.service, o.wood_type,
            o.amount_due_cents, o.time_commitment,
            d.display_name AS driver_name,
            (SELECT response FROM driver_availability a
              WHERE a.driver_id = r.driver_id AND a.delivery_date = ?) AS availability,
            dr.training_status,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = r.driver_id AND dv.active = 1) AS connected
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN drivers dr ON dr.id = r.driver_id
      WHERE r.route_date = ? AND r.status != 'CANCELED' AND s.status != 'CANCELED'
      ORDER BY r.driver_id, s.stop_sequence`
  ).bind(date, date).all();

  const orderIds = [...new Set(placed.map((p) => p.order_id))];
  const itemsByOrder = new Map();
  for (let i = 0; i < orderIds.length; i += 80) {
    const slice = orderIds.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: rows = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces FROM order_items
        WHERE order_id IN (${q}) ORDER BY order_id, seq`
    ).bind(...slice).all();
    for (const r of rows) {
      if (!itemsByOrder.has(r.order_id)) itemsByOrder.set(r.order_id, []);
      itemsByOrder.get(r.order_id).push(r);
    }
  }

  /* Each order in its own wood (wood-type-1). */
  const wood = await woodContext(db);
  const jeOf = (p) => {
    const lines = itemsByOrder.get(p.order_id);
    const ostd = forWood(std, wood.of({ wood_type: p.wood_type, planned_date: date }));
    return lines && lines.length
      ? lines.reduce((n, it) => n + (Number(it.quantity) || 1) *
          juniorEquivalent(it.package, ostd, it.custom_pieces), 0)
      : juniorEquivalent(p.package, ostd, p.custom_pieces);
  };
  const minutesOf = (p) => {
    const lines = itemsByOrder.get(p.order_id);
    return (lines && lines.length
      ? serviceMinutesForItems(lines.map((i) => ({
          package: i.package, quantity: i.quantity, custom_pieces: i.custom_pieces })),
          p.service, assumptions, std)
      : 0) || 0;
  };

  /* WHO CANNOT DRIVE THIS DAY ANY MORE. Availability is the common one; a
     driver whose phone was disconnected is the same problem with a different
     cause, and is treated the same way. Training status is not one of them
     (owner 2026-10-17): it never takes a driver's deliveries away. */
  const brokenDrivers = new Map();
  for (const p of placed) {
    if (!p.driver_id || brokenDrivers.has(p.driver_id)) continue;
    const said = String(p.availability || '').toUpperCase();
    let why = null;
    if (said === 'NO') why = 'said no to this Saturday';
    else if (!p.connected) why = 'has no connected phone';
    if (why) brokenDrivers.set(p.driver_id, { driver_name: p.driver_name, why });
  }

  /* Work already done stays done. A completed stop is not orphaned by anything;
     it happened. */
  const orphans = placed.filter((p) =>
    brokenDrivers.has(p.driver_id) && p.stop_status !== 'COMPLETE' &&
    p.route_status !== 'APPROVED');
  const approvedOrphans = placed.filter((p) =>
    brokenDrivers.has(p.driver_id) && p.route_status === 'APPROVED' &&
    p.stop_status !== 'COMPLETE');

  /* WHO CAN TAKE THEM, and exactly what each is already carrying. Everybody
     unaffected keeps what they have — this only ever adds. */
  const { results: drivers = [] } = await db.prepare(
    `SELECT d.id, d.display_name, d.training_status,
            (SELECT response FROM driver_availability a
              WHERE a.driver_id = d.id AND a.delivery_date = ?) AS availability,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = d.id AND dv.active = 1) AS connected
       FROM drivers d
      WHERE d.active = 1 AND ${DRIVES_SQL_BARE} AND d.practice_session_id IS NULL
      ORDER BY d.display_name`
  ).bind(date).all();

  const trucks = await trucksByDriver(db, { date });
  const orphanIds = new Set(orphans.map((o) => o.stop_id));

  const fleet = [];
  for (const d of drivers) {
    if (brokenDrivers.has(d.id)) continue;
    if (String(d.availability || '').toUpperCase() !== 'YES') continue;
    if (!d.connected) continue;
    const mine = placed.filter((p) => p.driver_id === d.id && !orphanIds.has(p.stop_id));
    /* An approved route is a commitment already sent; it is not a place to put
       repair work without a full replan. */
    if (mine.some((p) => p.route_status === 'APPROVED')) continue;
    /* Where repair work may go is planning: the planner's capacity (OS1 review S5). */
    const capacity = planningCapacityOf(trucks.get(d.id) || null);
    fleet.push({
      driver_id: d.id, driver_name: d.display_name,
      /* Between equals the trained driver is chosen first; never a filter. */
      trained: String(d.training_status || '').toUpperCase() === 'READY',
      capacity, capacity_known: capacity !== null,
      lines: mine.map((p) => ({ id: p.order_id, je: jeOf(p) })),
      stops: mine.map((p) => ({ ...p, je: jeOf(p), minutes: minutesOf(p) })),
      minutes: mine.reduce((n, p) => n + minutesOf(p), 0)
    });
  }

  const loadsOf = (f, extra) => {
    const items = f.lines.concat(extra === undefined ? [] : [{ id: '__x__', je: extra }]);
    return f.capacity_known ? packLoads(items, f.capacity).loads : 1;
  };

  /* Biggest first, promised times first — the same order the initial
     suggestion uses, so the repair behaves the way the day was built. */
  const toPlace = orphans.slice().sort((a, b) => {
    const ac = String(a.time_commitment || '').trim() ? 1 : 0;
    const bc = String(b.time_commitment || '').trim() ? 1 : 0;
    if (ac !== bc) return bc - ac;
    return jeOf(b) - jeOf(a);
  });

  const moves = [];
  const stillUnplaced = [];
  let addedReloads = 0;

  for (const p of toPlace) {
    const je = jeOf(p);
    const measured = fleet.filter((f) => f.capacity_known);
    const fitsNow = measured.filter((f) =>
      je <= f.capacity + 0.0001 && loadsOf(f, je) <= Math.max(1, loadsOf(f)));

    let target = null, causesReload = false, provisional = false;
    if (fitsNow.length) {
      target = fitsNow.sort((a, b) => {
        if (a.stops.length !== b.stops.length) return a.stops.length - b.stops.length;
        if (a.minutes !== b.minutes) return a.minutes - b.minutes;
        return (a.trained === b.trained) ? 0 : (a.trained ? -1 : 1);
      })[0];
    } else {
      const able = measured.filter((f) => je <= f.capacity + 0.0001);
      if (able.length) {
        target = able.sort((a, b) => {
          const la = loadsOf(a, je), lb = loadsOf(b, je);
          if (la !== lb) return la - lb;
          if (a.minutes !== b.minutes) return a.minutes - b.minutes;
          return (a.trained === b.trained) ? 0 : (a.trained ? -1 : 1);
        })[0];
        causesReload = true;
      } else {
        /* Nothing evidenced can take it. An unmeasured truck can, provisionally
           and loudly — the same rule the initial suggestion follows. */
        const unmeasured = fleet.filter((f) => !f.capacity_known);
        if (unmeasured.length) {
          target = unmeasured.sort((a, b) => a.stops.length - b.stops.length)[0];
          provisional = true;
        }
      }
    }

    if (!target) {
      stillUnplaced.push({
        order_id: p.order_id, stop_id: p.stop_id, customer_name: p.customer_name,
        amount_due_cents: Number(p.amount_due_cents) || 0,
        amount_due_display: '$' + ((Number(p.amount_due_cents) || 0) / 100).toFixed(2),
        why: fleet.length === 0
          ? 'Nobody else has said yes to this Saturday.'
          : 'No remaining driver has room for this order.',
        fix: fleet.length === 0 ? 'ASK DRIVERS' : 'UPDATE TRUCK'
      });
      continue;
    }

    const before = loadsOf(target);
    target.lines.push({ id: p.order_id, je });
    target.stops.push({ ...p, je, minutes: minutesOf(p) });
    target.minutes += minutesOf(p);
    if (causesReload && loadsOf(target) > Math.max(1, before)) addedReloads += 1;

    moves.push({
      order_id: p.order_id, stop_id: p.stop_id, customer_name: p.customer_name,
      amount_due_cents: Number(p.amount_due_cents) || 0,
      from_driver_id: p.driver_id, from_driver_name: p.driver_name,
      to_driver_id: target.driver_id, to_driver_name: target.driver_name,
      adds_reload: causesReload,
      capacity_unverified: provisional,
      note: p.customer_name + ' → ' + target.driver_name +
        (provisional ? ' (capacity not yet verified)' : (causesReload ? ' (adds a barn reload)' : ''))
    });
  }

  /* Does the repaired day still keep every promise? */
  const commitmentConflicts = [];
  for (const f of fleet) {
    if (!f.stops.length) continue;
    const ordered = f.stops.slice();
    const packed = packLoads(ordered.map((x) => ({ id: x.order_id, je: x.je })), f.capacity);
    const check = checkCommitments(
      ordered.map((x) => ({ id: x.order_id, customer_name: x.customer_name,
        service_minutes: x.minutes, time_commitment: x.time_commitment })),
      { bandOf: (id) => packed.bands.get(id) || 1 });
    for (const c of check.conflicts) {
      commitmentConflicts.push({ ...c, driver_name: f.driver_name });
    }
  }

  const affectedCents = orphans.reduce((n, p) => n + (Number(p.amount_due_cents) || 0), 0);
  const unplacedCents = stillUnplaced.reduce((n, x) => n + x.amount_due_cents, 0);

  return {
    date, std,
    broken: [...brokenDrivers.entries()].map(([id, v]) => ({
      driver_id: id, driver_name: v.driver_name, why: v.why,
      stops: placed.filter((p) => p.driver_id === id && p.stop_status !== 'COMPLETE').length,
      amount_cents: placed.filter((p) => p.driver_id === id && p.stop_status !== 'COMPLETE')
        .reduce((n, p) => n + (Number(p.amount_due_cents) || 0), 0)
    })),
    orphans, approvedOrphans, moves, stillUnplaced, addedReloads,
    commitmentConflicts, affectedCents, unplacedCents,
    unchangedDrivers: fleet.filter((f) =>
      !moves.some((m) => m.to_driver_id === f.driver_id)).map((f) => f.driver_name)
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');

  const r = await buildRepair(db, date);

  return ok({
    delivery_date: date,
    needs_repair: r.orphans.length > 0,
    broken_drivers: r.broken,
    affected_stops: r.orphans.length,
    affected_cents: r.affectedCents,
    affected_display: '$' + (r.affectedCents / 100).toFixed(2),
    headline: r.orphans.length === 0
      ? (r.broken.length
          ? 'Nothing needs reassigning — their work is already done or approved.'
          : 'Nothing needs reassigning.')
      : r.broken.map((b) => b.driver_name).join(' and ') + ' can no longer drive. ' +
        r.orphans.length + ' deliver' + (r.orphans.length === 1 ? 'y' : 'ies') +
        ' need reassignment, ' + '$' + (r.affectedCents / 100).toFixed(2) + ' affected.',
    proposal: {
      moves: r.moves,
      unplaced: r.stillUnplaced,
      unplaced_cents: r.unplacedCents,
      unplaced_display: '$' + (r.unplacedCents / 100).toFixed(2),
      extra_reloads: r.addedReloads,
      commitment_conflicts: r.commitmentConflicts,
      /* PART 12: what a person needs to read in five seconds. */
      summary: r.moves.length
        ? r.moves.map((m) => m.note).join('; ') +
          '. Everyone else is unchanged.' +
          (r.addedReloads ? ' ' + r.addedReloads + ' extra barn reload.' : '') +
          (r.unplacedCents ? ' $' + (r.unplacedCents / 100).toFixed(2) +
            ' still has nobody.' : ' Nothing left unassigned.')
        : (r.orphans.length ? 'No remaining driver can take this work.' : 'Nothing to do.'),
      unchanged_drivers: r.unchangedDrivers
    },
    /* Approved routes are not repaired here. */
    approved_and_affected: r.approvedOrphans.map((p) => ({
      order_id: p.order_id, customer_name: p.customer_name,
      driver_name: p.driver_name,
      what: 'This is on a day that has already been approved and sent.',
      action: 'Re-plan the whole day.' })),
    note: 'This is a suggestion. Nothing has been changed, nothing approved, ' +
      'and nobody has been told anything.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');
  if (body.apply !== true) {
    return badRequest('Send apply: true to write this repair into the draft.',
      { applied: false });
  }

  const writeKey = String(body.write_key || '').trim();
  const r = await buildRepair(db, date);
  if (!r.moves.length) {
    return ok({ applied: false, moved: 0,
      note: 'There was nothing to reassign.' });
  }

  const ts = nowIso();
  const statements = [];
  if (writeKey) {
    statements.push(db.prepare(
      `INSERT INTO write_keys (write_key, scope, created_at) VALUES (?, 'REASSIGN', ?)`
    ).bind('reassign:' + date + ':' + writeKey, ts));
  }

  /* Each move is a delete and an insert on the receiving driver's DRAFT route,
     guarded so an approval landing mid-flight changes nothing. */
  const routeByDriver = new Map();
  const { results: routes = [] } = await db.prepare(
    `SELECT id, driver_id, status FROM routes WHERE route_date = ? AND status != 'CANCELED'`
  ).bind(date).all();
  for (const row of routes) routeByDriver.set(row.driver_id, row);

  const seqByDriver = new Map();
  for (const m of r.moves) {
    let route = routeByDriver.get(m.to_driver_id);
    let routeId;
    if (route) {
      routeId = route.id;
    } else {
      /* A route canceled by an approval that emptied it is this driver's row back (route-row.mjs). */
      const row = await draftRouteRow(db, { date, driverId: m.to_driver_id, ts });
      routeId = row.routeId;
      routeByDriver.set(m.to_driver_id, { id: routeId, driver_id: m.to_driver_id, status: 'DRAFT' });
      statements.push(row.statement);
    }

    if (!seqByDriver.has(routeId)) {
      const last = await db.prepare(
        `SELECT COALESCE(MAX(stop_sequence), 0) AS n FROM route_stops WHERE route_id = ?`
      ).bind(routeId).first();
      seqByDriver.set(routeId, Number((last && last.n) || 0));
    }
    const seq = seqByDriver.get(routeId) + 1;
    seqByDriver.set(routeId, seq);

    const draftOnly = `AND EXISTS (SELECT 1 FROM routes g
                                     WHERE g.id = route_stops.route_id
                                       AND g.status != 'APPROVED')`;
    statements.push(db.prepare(
      `DELETE FROM route_stops WHERE id = ? ${draftOnly}`).bind(m.stop_id));
    statements.push(db.prepare(
      `INSERT INTO route_stops
         (id, route_id, order_id, stop_sequence, status, version, created_at, updated_at)
       SELECT ?, ?, ?, ?, 'PENDING', 0, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM routes g WHERE g.id = ? AND g.status = 'APPROVED')`
    ).bind(newId('stp'), routeId, m.order_id, seq, ts, ts, routeId));
    statements.push(db.prepare(
      `UPDATE orders SET revision = revision + 1, updated_at = ? WHERE id = ?`
    ).bind(ts, m.order_id));
  }

  for (const routeId of seqByDriver.keys()) {
    statements.push(db.prepare(
      `UPDATE routes SET version = version + 1, updated_at = ?
        WHERE id = ? AND status != 'APPROVED'`).bind(ts, routeId));
  }

  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
    action: 'DRAFT_REASSIGNED', entityType: 'route_date', entityId: date,
    after: { moved: r.moves.length, write_key: writeKey || null,
      moves: r.moves.map((m) => ({ order_id: m.order_id, to: m.to_driver_id })) }
  }));

  try {
    await db.batch(statements);
  } catch (err) {
    const msg = String((err && err.message) || err);
    /* ONLY THIS WRITE KEY MEANS REPLAY — see suggest-assignments.js. Any other
       uniqueness failure rolled the whole batch back, and telling the Operator
       it was already applied would leave orphaned customers on nobody's route
       while he stopped retrying. */
    if (writeKey) {
      const spent = await db.prepare(
        `SELECT write_key FROM write_keys WHERE write_key = ?`
      ).bind('reassign:' + date + ':' + writeKey).first();
      if (spent) {
        return ok({ applied: false, already_applied: true,
          note: 'That repair was already applied. Nothing was moved twice.' });
      }
    }
    return badRequest('The repair could not be saved — the day may have changed ' +
      'while you were looking at it. Nothing was changed here. Pull the latest ' +
      'and try again.',
      { applied: false, reload_required: true, detail: msg });
  }

  /* VERIFY THE MOVES ACTUALLY LANDED (5.0H.20).

     The target insert is guarded on the receiving route still being a DRAFT. If
     it was approved between the proposal and the batch, the source delete
     succeeds and the insert quietly writes nothing — leaving an orphaned
     customer on no route at all while the response says `applied: true`. That
     is worse than the situation the repair was fixing. */
  const wantedIds = r.moves.map((m) => m.order_id);
  const actual = new Map();
  for (let i = 0; i < wantedIds.length; i += 80) {
    const slice = wantedIds.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const { results: rows = [] } = await db.prepare(
      `SELECT s.order_id, rt.driver_id FROM route_stops s
         JOIN routes rt ON rt.id = s.route_id
        WHERE rt.route_date = ? AND rt.status != 'CANCELED' AND s.order_id IN (${q})`
    ).bind(date, ...slice).all();
    for (const row of rows) actual.set(row.order_id, row.driver_id);
  }

  /* THE CUSTOMER IS WITH THE DRIVER WE SAID, OR THE MOVE DID NOT HAPPEN.

     Checking only that a stop exists was satisfied by the ORIGINAL stop — so a
     concurrent approval could block both guarded statements and the response
     would still say `applied: true` while the customer stayed with the driver
     who had dropped out. That is worse than the problem being repaired. */
  const lost = r.moves.filter((m) => actual.get(m.order_id) !== m.to_driver_id);
  if (lost.length) {
    return badRequest('That repair could not be completed — the day may have been ' +
      'approved while you were looking at it. Pull the latest and look before ' +
      'trying again.',
      { applied: false, reload_required: true,
        not_moved: lost.map((m) => ({ order_id: m.order_id,
          customer_name: m.customer_name, intended_driver: m.to_driver_name,
          currently_with: actual.get(m.order_id) || null })) });
  }

  return ok({
    applied: true,
    moved: r.moves.length,
    moves: r.moves,
    unplaced: r.stillUnplaced,
    extra_reloads: r.addedReloads,
    approved: false,
    note: 'The draft was repaired. Nothing has been approved and nobody has ' +
      'been told anything — review the day and approve it when you are ready.'
  });
});
