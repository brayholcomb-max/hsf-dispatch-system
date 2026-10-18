/* /api/operator/roster — the real roster, training, and preferred group.

     GET                → drivers with training, preferred-group flag, devices
     POST { drivers:[] } → upsert roster entries BY NAME (idempotent)
     POST { driver_id, training_result: PASS|NEEDS_MORE, note, route_stop_id }
     POST { driver_id, preferred_group: true|false }
     POST { driver_id, training_status: READY|NEEDS_TRAINING|IN_TRAINING }
     POST { driver_id, display_name }   RENAME a driver (operator-release-b-3): the same person, a new name

   Rules kept honest:
     * Nothing here invents a phone number or truck. Missing stays NULL and the
       Operator can fill it in later.
     * NEEDS_TRAINING never becomes READY as a side effect of an import. Only an
       explicit PASS result moves a driver, and every move is recorded in
       training_events.
     * Preferred-group membership is Operator-controlled data. Analytics may
       recommend a change; nothing changes it silently. */

import { handler, ok, json, badRequest, notFound, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { drives, splitsOnly, normalizeRole, roleLabel } from '../../_lib/roles.mjs';
import { workStatesBatch } from '../../_lib/work-state.mjs';
import { businessToday } from '../../_lib/business-date.mjs';

const STATUSES = ['READY', 'IN_TRAINING', 'NEEDS_TRAINING'];

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  /* HOW LONG EACH PART TOOK (operator-p0-operability-1). Said in a Server-Timing header, which
     Chrome's Network panel shows, and as `_timing` in the body only where test controls are on. */
  const t0 = Date.now();
  const marks = {};
  const mark = (k) => { marks[k] = Date.now() - t0; };
  const { results = [] } = await db.prepare(
    `SELECT d.*,
            (SELECT COUNT(*) FROM driver_devices dv WHERE dv.driver_id = d.id AND dv.active = 1) AS device_count,
            (SELECT MAX(dv.last_seen_at) FROM driver_devices dv WHERE dv.driver_id = d.id AND dv.active = 1) AS last_seen_at,
            (SELECT COUNT(*) FROM route_stops s JOIN routes r ON r.id = s.route_id
              WHERE r.driver_id = d.id AND s.status = 'COMPLETE') AS completed_stops
       FROM drivers d
      WHERE d.active = 1
      ORDER BY d.preferred_group DESC, d.driver_tier, d.display_name`
  ).all();

  const { results: training = [] } = await db.prepare(
    `SELECT * FROM training_events ORDER BY created_at DESC LIMIT 100`
  ).all();

  /* WHAT EACH DRIVER IS DOING RIGHT NOW (5.0H.58, Phase 3), decided on the
     server. `device_count` says a phone exists; this says whether the person
     holding it is working, and only leaving the barn makes that true. */
  const asOf = new URL(context.request.url).searchParams.get('date') ||
    businessToday();
  mark('roster_ms');
  /* EVERY DRIVER AT ONCE (operator-p0-operability-1). This awaited workStateFor() per driver:
     two or three D1 round trips each, one driver after another, so a forty-name roster paid eighty
     to a hundred and twenty sequential round trips before the screen could draw a single row. The
     batch read asks the same questions for everybody in two rounds. */
  const states = await workStatesBatch(db, results.map((d) => d.id), { date: asOf });
  mark('work_state_ms');
  for (const d of results) {
    const w = states.get(String(d.id));
    d.work_state = w.state;
    d.working = w.working;
    d.work_words = w.words;
    d.work_why = w.why;
    /* 5.0H.66 — WHEN THE DAY WAS ACTUALLY CLOSED, and null while it is not.
       This used to be unanswerable: the server called a route closed on its
       last delivery and had no close time to report. */
    d.closed_at = w.closed_at || null;
    d.closed_by = w.closed_by || null;
  }

  const total_ms = Date.now() - t0;
  /* Each part's own duration, the same numbers the header carries. */
  const timing = { roster_ms: marks.roster_ms || 0, work_state_ms: (marks.work_state_ms || 0) - (marks.roster_ms || 0),
    total_ms, drivers: results.length };
  return json({ ok: true,
    ...(testControlsEnabled(context.env) ? { _timing: timing } : {}),
    drivers: results,
    work_state_date: asOf,
    preferred_group: results.filter((d) => d.preferred_group).map((d) => d.display_name),
    training_history: training,
    counts: {
      total: results.length,
      /* Counted over people who actually drive: a splitter is not "a driver who
         needs training", and counting them that way made the roster look like
         it had a training backlog it does not have. */
      ready: results.filter((d) => drives(d) && d.training_status === 'READY').length,
      needs_training: results.filter((d) => drives(d) && d.training_status === 'NEEDS_TRAINING').length,
      drivers: results.filter((d) => drives(d)).length,
      splitters_only: results.filter((d) => splitsOnly(d)).length,
      paired: results.filter((d) => d.device_count > 0).length
    }
  }, 200, { 'Server-Timing': 'roster;dur=' + timing.roster_ms + ', work_state;dur=' + timing.work_state_ms +
    ', total;dur=' + total_ms });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const ts = nowIso();

  /* --- bulk roster upsert, matched by display_name so re-running is safe --- */
  if (Array.isArray(body.drivers)) {
    const out = [];
    for (const d of body.drivers) {
      const name = String(d.display_name || '').trim();
      if (!name) continue;
      const status = STATUSES.indexOf(String(d.training_status || '').toUpperCase()) !== -1
        ? String(d.training_status).toUpperCase() : 'READY';   /* new drivers READY by default (owner 2026-10-17) */
      const existing = await db.prepare(`SELECT * FROM drivers WHERE display_name = ?`).bind(name).first();

      if (existing) {
        /* An import NEVER promotes anyone. Only an explicit PASS result or the
           roster's MARK TRAINED moves an existing driver to READY. Training is
           information, never a gate (owner 2026-10-17), so this keeps a record,
           not a route. A demotion in the import is honoured. */
        const keepStatus = (status === 'READY' && existing.training_status !== 'READY')
          ? existing.training_status
          : status;
        await db.prepare(
          `UPDATE drivers SET preferred_group = ?, driver_tier = ?, role = ?, notes = ?,
                  training_status = ?, updated_at = ? WHERE id = ?`
        ).bind(
          d.preferred_group ? 1 : (existing.preferred_group || 0),
          Number.isFinite(Number(d.driver_tier)) ? Number(d.driver_tier) : existing.driver_tier,
          d.role || existing.role, d.notes !== undefined ? d.notes : existing.notes,
          keepStatus, ts, existing.id
        ).run();
        out.push({ driver_id: existing.id, display_name: name, created: false, training_status: keepStatus });
      } else {
        const id = newId('drv');
        await db.prepare(
          `INSERT INTO drivers (id, display_name, phone, active, training_status, driver_tier,
                                preferred_group, role, notes, created_at, updated_at)
           VALUES (?, ?, NULL, 1, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, name, status,
          Number.isFinite(Number(d.driver_tier)) ? Number(d.driver_tier) : (d.preferred_group ? 1 : 3),
          d.preferred_group ? 1 : 0, d.role || 'DRIVER', d.notes || null, ts, ts).run();
        await db.prepare(
          `INSERT INTO training_events (id, driver_id, event_type, to_status, note, created_at, created_by)
           VALUES (?, ?, 'STATUS_CHANGE', ?, 'Roster import', ?, ?)`
        ).bind(newId('trn'), id, status, ts, actor.identity).run();
        out.push({ driver_id: id, display_name: name, created: true, training_status: status });
      }
    }
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'ROSTER_IMPORT',
      entityType: 'roster', entityId: null, after: { count: out.length }
    });
    return ok({ imported: out.length, drivers: out, note: 'No phone numbers or trucks were invented — fill those in when you know them.' });
  }

  const driverId = String(body.driver_id || '').trim();
  if (!driverId) return badRequest('driver_id is required');
  const driver = await db.prepare(`SELECT * FROM drivers WHERE id = ?`).bind(driverId).first();
  if (!driver) return notFound('No such driver');

  /* --- record a supervised-training result ---

     5.0D, on the owner's instruction: a supervised delivery is RECORDED, and it
     changes nothing on its own. Whether someone is trained is Bray's or Harlan's
     call, made in the roster, not a conclusion the software reaches from one
     delivery going well. The status is left exactly as it was. */
  if (body.training_result) {
    const result = String(body.training_result).toUpperCase();
    if (['PASS', 'NEEDS_MORE'].indexOf(result) === -1) return badRequest('training_result must be PASS or NEEDS_MORE');
    await db.prepare(
      `INSERT INTO training_events (id, driver_id, route_stop_id, event_type, from_status, to_status, supervisor, note, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('trn'), driverId, body.route_stop_id || null,
      result === 'PASS' ? 'RESULT_PASS' : 'RESULT_NEEDS_MORE',
      driver.training_status, driver.training_status,        // unchanged, deliberately
      body.supervisor || actor.identity, body.note || null, ts, actor.identity).run();
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'TRAINING_RESULT_' + result,
      entityType: 'driver', entityId: driverId,
      before: { training_status: driver.training_status },
      after: { training_status: driver.training_status, recorded_result: result }
    });
    return ok({
      driver_id: driverId,
      training_status: driver.training_status,
      recorded: result,
      status_changed: false,
      note: 'Recorded. Training status is set by the Operator in ROSTER — a supervised result never changes it automatically.'
    });
  }

  /* --- RENAME A DRIVER (operator-release-b-3, owner 2026-10-12) ---

     There was no way to change a driver's display_name: the roster import above matches BY NAME, so importing the
     new spelling would have created a second driver with no phone, no truck and no history. This is the smallest
     honest action: it changes the one column and nothing else.

       * the id never changes, so the phone that paired to him, his routes, hours, pay and every audit row still
         belong to him; pairing is by id, never by name
       * a blank name is refused, and so is a name another ACTIVE driver already has (compared without regard to
         case or extra spaces): two people the roster cannot tell apart is how a route goes to the wrong phone
       * one audit row with the name before and after
       * history that wrote the old name into its own text (a sent route's snapshot, a pay note) is left as it was:
         it records what was true that day

     The name goes alone: this branch does not also apply other fields in the same request. */
  if (body.display_name !== undefined) {
    const name = String(body.display_name === null ? '' : body.display_name).replace(/\s+/g, ' ').trim();
    if (!name) return badRequest('A driver needs a name. Type the name to use.');
    if (name.length > 80) return badRequest('That name is too long (80 letters at most).');
    if (name === driver.display_name) {
      return ok({ driver_id: driverId, display_name: driver.display_name, unchanged: true });
    }
    const clash = await db.prepare(
      `SELECT id, display_name FROM drivers
        WHERE active = 1 AND id != ? AND LOWER(TRIM(display_name)) = LOWER(?)
        LIMIT 1`).bind(driverId, name).first();
    if (clash) {
      return badRequest('Another active driver is already called ' + clash.display_name +
        '. Use a name that tells them apart (add a last initial).', { name_taken: true });
    }
    await db.prepare(`UPDATE drivers SET display_name = ?, updated_at = ? WHERE id = ?`).bind(name, ts, driverId).run();
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'DRIVER_RENAMED',
      entityType: 'driver', entityId: driverId,
      before: { display_name: driver.display_name }, after: { display_name: name }
    });
    return ok({ driver_id: driverId, display_name: name, previous_display_name: driver.display_name, renamed: true });
  }

  /* --- preferred group membership --- */
  if (body.preferred_group !== undefined) {
    const on = body.preferred_group ? 1 : 0;
    await db.prepare(`UPDATE drivers SET preferred_group = ?, updated_at = ? WHERE id = ?`)
      .bind(on, ts, driverId).run();
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: 'PREFERRED_GROUP_SET',
      entityType: 'driver', entityId: driverId,
      before: { preferred_group: driver.preferred_group }, after: { preferred_group: on }
    });
    return ok({ driver_id: driverId, preferred_group: !!on });
  }

  /* --- direct status / detail edit --- */
  const fields = {};
  if (body.training_status) {
    const st = String(body.training_status).toUpperCase();
    if (STATUSES.indexOf(st) === -1) return badRequest('training_status must be one of ' + STATUSES.join(', '));
    fields.training_status = st;
  }
  if (body.role !== undefined) {
    const r = normalizeRole(body.role);
    if (!r) return badRequest('role must be DRIVER, SPLITTER or BOTH');
    fields.role = r;
  }
  if (body.phone !== undefined) fields.phone = body.phone || null;
  if (body.notes !== undefined) fields.notes = body.notes || null;
  if (body.driver_tier !== undefined) fields.driver_tier = Number(body.driver_tier) || 3;
  if (!Object.keys(fields).length) return badRequest('Nothing to update');

  const sets = Object.keys(fields).map((k) => k + ' = ?').join(', ');
  await db.prepare(`UPDATE drivers SET ${sets}, updated_at = ? WHERE id = ?`)
    .bind(...Object.values(fields), ts, driverId).run();

  /* The owner's decision, with its history and its consequences. */
  let routesNeedingReview = [];
  if (fields.training_status && fields.training_status !== driver.training_status) {
    await db.prepare(
      `INSERT INTO training_events (id, driver_id, event_type, from_status, to_status, note, created_at, created_by)
       VALUES (?, ?, 'STATUS_CHANGE', ?, ?, ?, ?, ?)`
    ).bind(newId('trn'), driverId, driver.training_status, fields.training_status,
      body.note || 'Operator set training status', ts, actor.identity).run();

    /* Taking someone off the trained list does not cancel or mutate work that
       is already assigned — it surfaces it for the Operator to look at. A route
       with a started stop is never touched at all. */
    if (fields.training_status !== 'READY') {
      const { results = [] } = await db.prepare(
        `SELECT r.id, r.route_date, r.version,
                (SELECT COUNT(*) FROM route_stops s
                  WHERE s.route_id = r.id AND s.status != 'PENDING') AS started_stops
           FROM routes r
          WHERE r.driver_id = ? AND r.status = 'APPROVED' AND r.route_date >= ?`
      ).bind(driverId, businessToday()).all();
      routesNeedingReview = results.map((r) => ({
        route_id: r.id,
        route_date: r.route_date,
        version: r.version,
        in_progress: Number(r.started_stops) > 0,
        reason: Number(r.started_stops) > 0
          ? 'This route is already under way — it was left running. Review it.'
          : 'Assigned to a driver who is no longer marked trained. Needs your review.'
      }));
    }
  }
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'DRIVER_UPDATE',
    entityType: 'driver', entityId: driverId, before: driver, after: fields
  });
  return ok({
    driver_id: driverId,
    updated: fields,
    routes_needing_review: routesNeedingReview
  });
});
