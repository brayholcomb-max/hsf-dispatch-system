/* THE SERVER HOLDS THE PLAN IT OFFERED.

   5.0H.4 claimed "the submitted plan is checked against the offered one". It was
   not. The check was:

       const submittedFingerprint = assignmentsFingerprint(body.assignments);
       const claimedFingerprint   = String(body.plan_fingerprint || '').trim();
       if (claimedFingerprint && claimedFingerprint !== submittedFingerprint) …

   Both sides come from the request. A caller that changes the assignments and
   recomputes the fingerprint passes, and a caller that simply omits
   `plan_fingerprint` skips the check entirely — the `&&` made it optional. The
   server never held the plan it had offered, so there was nothing to compare
   against. It read like a boundary and was a formality.

   What a boundary looks like: GET writes the exact plan to `plan_artifacts` and
   returns an opaque high-entropy token. POST presents the token; the server
   loads ITS OWN copy and compares the submitted assignments to the fingerprint
   stored in that row. Nothing the client sends can change what is on the other
   side of that comparison.

   The token is also scoped — date, source, data mode, operator — so one cannot
   be replayed against a different day or a different Operator, and it expires,
   because a plan worked out three hours ago is not a plan. */

import { newId, nowIso } from './db.mjs';
import { sha256Hex } from './auth.mjs';
import { assignmentsFingerprint } from './day-commit.mjs';

/* Long enough that guessing is not a strategy. */
export function newPlanToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return 'plt_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* A plan is worked out from a moment's facts. Ten minutes is long enough to
   read it and decide, short enough that the world has probably not moved. The
   revision check is the real guard; this only stops a token sitting in a tab
   overnight from being usable at all. */
export const PLAN_TTL_MS = 10 * 60 * 1000;

/* THE AUTHORITY IS GLOBAL PER DATA MODE, AND CODE DOES NOT ADVANCE IT.

   5.0H.5's revision was per delivery date, advanced by endpoint code in a call
   AFTER the mutation — five endpoints bumped late, eight writer classes never
   bumped, and the hash it protected reads orders, drivers, trucks, standards,
   travel legs and geocodes GLOBALLY, so a "current" date revision proved
   nothing about most of the inputs anyway.

   Since 0016 the authority is `planning_authority (data_mode, revision)` and
   AFTER-triggers on every planning-input table advance it inside the writer's
   own transaction — every writer that exists or will ever exist, including
   scripts and the intake bridge. There is deliberately no bumpRevision()
   export any more: application code advancing the counter is exactly the
   discipline-based model that failed, and anything that needs the revision to
   move should be writing a planning input, which moves it by trigger. */
export async function currentRevision(db, _date, dataMode = 'PRODUCTION') {
  const row = await db.prepare(
    `SELECT revision FROM planning_authority WHERE data_mode = ?`
  ).bind(dataMode).first();
  return row ? Number(row.revision) : 0;
}

/* The date-scoped half of the composite authority (0017). A date nothing
   date-scoped has ever touched is revision 0, and 0 is approvable — a fresh
   Saturday must not need a ceremony before its first plan. */
export async function currentDateRevision(db, date, dataMode = 'PRODUCTION') {
  const row = await db.prepare(
    `SELECT revision FROM planning_authority_dates WHERE delivery_date = ? AND data_mode = ?`
  ).bind(date, dataMode).first();
  return row ? Number(row.revision) : 0;
}

/* Issued by GET. This row IS the plan, as far as approval is concerned. */
export async function issuePlanArtifact(db, {
  planId, date, source, dataMode = 'PRODUCTION', operatorId,
  assignments, eligibleOrderIds, inputHash, standardsRev, travelBasis
}) {
  const token = newPlanToken();
  const ts = nowIso();
  const expires = new Date(Date.now() + PLAN_TTL_MS).toISOString();
  /* CANONICAL, AND DELIBERATELY NARROW. The artifact is the DECISION — who
     carries whom, in what order — and nothing else, so that nothing incidental
     can ride along and become authoritative by accident.

     The planned times are the one exception, added in 5.0H.44, and they earn it
     for two reasons. They are computed by the server's own scheduler and never
     supplied by a caller: `assignments` here comes from recommendPlan(), not
     from a request body. And approval reads this row rather than the request,
     so this is the only place the approved schedule can be frozen from — the
     Operator app posts order ids alone, and a baseline read from the post would
     be null on every route while every screen reported a perfect day.

     They cannot move the fingerprint, which reads driver_id and the ordered
     order_ids and nothing else. That is what makes it a fingerprint of the
     decision rather than of its presentation, and it is checked by the
     assertion in tests/backend/live-progress.test.mjs that an approval sending
     only order ids still matches. */
  const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v))
    ? null : Math.round(Number(v)));
  const canonical = (assignments || []).map((a) => ({
    driver_id: String(a.driver_id),
    starts_at_barn: a.starts_at_barn || null,
    finishes: a.finishes || null,
    paid_minutes: num(a.paid_minutes),
    load_segments: Array.isArray(a.load_segments) ? a.load_segments : null,
    /* Where the times came from, when that is not the planner's own plan (replan-after-drop-1). */
    ...(a.times_basis ? { times_basis: String(a.times_basis) } : {}),
    /* A TWO-WINDOW DAY (schedule-calendar-1): the two parts of one driver's day, computed by the server's planner
       (foldParts), so approval freezes the break where the plan put it. Absent on every ordinary day. */
    ...(Array.isArray(a.parts) && a.parts.length ? { parts: a.parts.map((p) => ({ part: num(p.part), starts_at_barn: p.starts_at_barn || null,
      finishes: p.finishes || null, paid_minutes: num(p.paid_minutes), first_stop: num(p.first_stop), stops: num(p.stops) })) } : {}),
    stops: (a.stops || []).map((s) => ({
      order_id: String(s.order_id),
      planned_arrival_min: num(s.planned_arrival_min),
      planned_departure_min: num(s.planned_departure_min),
      /* A PORTION OF A SPLIT ORDER (order-split-trips-1), computed by the server's planner like the
         times above and read back by approval from here, never from the request. The fingerprint
         still reads driver and ordered order ids only, so the order id appears once per trip. */
      ...(s.visit ? { visit: {
        key: num(s.visit.key), index: num(s.visit.index), count: num(s.visit.count),
        final: !!s.visit.final, je: Number(s.visit.je) || 0,
        pieces: s.visit.pieces === null || s.visit.pieces === undefined ? null : num(s.visit.pieces),
        items: (s.visit.items || []).map((it) => ({ package: String(it.package || '').toUpperCase(),
          quantity: num(it.quantity) || 1, custom_pieces: it.custom_pieces == null ? null : num(it.custom_pieces) })),
        label: s.visit.label || null, order_label: s.visit.order_label || null,
        /* A PART OF AN OPERATOR SPLIT ACROSS DRIVERS (split-order-1). Approval re-reads the split itself from the
           database (who carries which part, who collects); this only says the stop is one. */
        ...(s.visit.split ? { split: true } : {}) } } : {})
    }))
  }));

  await db.prepare(
    `INSERT INTO plan_artifacts
       (plan_token, plan_id, delivery_date, source, data_mode, operator_id,
        assignments_json, fingerprint, eligible_json, input_hash, plan_revision,
        date_revision, standards_rev, travel_basis, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(token, planId, date, source, dataMode, operatorId || null,
    JSON.stringify(canonical), assignmentsFingerprint(canonical),
    JSON.stringify(eligibleOrderIds || []), inputHash,
    await currentRevision(db, date, dataMode),
    await currentDateRevision(db, date, dataMode),
    standardsRev ?? null, travelBasis || null, ts, expires).run();

  /* THE LAST PLAN OFFERED, FOR SCHEDULE'S CALENDAR (schedule-calendar-1, migration 0107). The artifact above is pruned an
     hour after it expires; this picture of the offer stays until the day is approved or has passed, so a draft never
     vanishes from the calendar. Read by nothing else, and a failure here never costs the plan. */
  await db.prepare(
    `INSERT INTO calendar_plan_snapshots (delivery_date, data_mode, source, plan_id, assignments_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(delivery_date, data_mode) DO UPDATE SET source = excluded.source, plan_id = excluded.plan_id,
       assignments_json = excluded.assignments_json, created_at = excluded.created_at`
  ).bind(date, dataMode, source || null, planId || null, JSON.stringify(canonical), ts).run().catch(() => null);

  return { token, expires_at: expires, fingerprint: assignmentsFingerprint(canonical) };
}

export const PLAN_REFUSALS = {
  NO_TOKEN: 'NO_TOKEN',
  UNKNOWN_TOKEN: 'UNKNOWN_TOKEN',
  EXPIRED: 'EXPIRED',
  ALREADY_USED: 'ALREADY_USED',
  WRONG_DATE: 'WRONG_DATE',
  WRONG_SOURCE: 'WRONG_SOURCE',
  WRONG_MODE: 'WRONG_MODE',
  WRONG_OPERATOR: 'WRONG_OPERATOR',
  PLAN_ID_MISMATCH: 'PLAN_ID_MISMATCH',
  NO_FINGERPRINT: 'NO_FINGERPRINT',
  ALTERED_PLAN: 'ALTERED_PLAN'
};

/* THE COMPARISON THAT MATTERS.

   `submitted` is what the caller wants approved. `artifact.fingerprint` is what
   the server offered, stored server-side. They are compared, and the caller's
   own `plan_fingerprint` is compared to BOTH — not because it adds security,
   but because a mismatch there means the client and the server disagree about
   what is on screen, which is worth refusing on its own. */
export async function verifyPlanSubmission(db, {
  token, planId, date, source = 'OPTIMIZER', dataMode = 'PRODUCTION',
  operatorId, submittedAssignments, claimedFingerprint
}) {
  if (!token) {
    return { ok: false, code: PLAN_REFUSALS.NO_TOKEN,
      message: 'This approval did not come with the plan HSF issued. Open ROUTES again ' +
        'and approve from there. Nothing was changed.' };
  }

  const artifact = await db.prepare(
    `SELECT * FROM plan_artifacts WHERE plan_token = ?`
  ).bind(token).first();

  if (!artifact) {
    return { ok: false, code: PLAN_REFUSALS.UNKNOWN_TOKEN,
      message: 'HSF does not recognise that plan. Open ROUTES again. Nothing was changed.' };
  }
  if (artifact.consumed_at) {
    return { ok: false, code: PLAN_REFUSALS.ALREADY_USED, artifact,
      message: 'That plan has already been approved. Nothing was changed a second time.' };
  }
  if (Date.parse(artifact.expires_at) < Date.now()) {
    return { ok: false, code: PLAN_REFUSALS.EXPIRED, artifact,
      message: 'This plan is more than ten minutes old, so HSF will not approve it without ' +
        'a fresh look — a driver may have answered since. Open ROUTES again. Nothing was changed.' };
  }
  if (artifact.delivery_date !== date) {
    return { ok: false, code: PLAN_REFUSALS.WRONG_DATE, artifact,
      message: 'That plan was worked out for ' + artifact.delivery_date + ', not ' + date +
        '. Nothing was changed.' };
  }
  if (String(artifact.source) !== String(source)) {
    return { ok: false, code: PLAN_REFUSALS.WRONG_SOURCE, artifact,
      message: 'That plan is the ' + artifact.source.toLowerCase() + ' one, and this approval ' +
        'claims to be ' + String(source).toLowerCase() + '. Nothing was changed.' };
  }
  if (String(artifact.data_mode) !== String(dataMode)) {
    return { ok: false, code: PLAN_REFUSALS.WRONG_MODE, artifact,
      message: 'That plan belongs to ' + artifact.data_mode + ' data, not ' + dataMode +
        '. Nothing was changed.' };
  }
  if (artifact.operator_id && operatorId && artifact.operator_id !== operatorId) {
    return { ok: false, code: PLAN_REFUSALS.WRONG_OPERATOR, artifact,
      message: 'That plan was issued to a different Operator device. Open ROUTES on this ' +
        'phone and approve from there. Nothing was changed.' };
  }
  if (planId && artifact.plan_id !== planId) {
    return { ok: false, code: PLAN_REFUSALS.PLAN_ID_MISMATCH, artifact,
      message: 'The plan id does not match the plan HSF issued. Nothing was changed.' };
  }
  if (!claimedFingerprint) {
    /* Not optional. It was, and that was the hole. */
    return { ok: false, code: PLAN_REFUSALS.NO_FINGERPRINT, artifact,
      message: 'This approval did not say which plan it is approving. Nothing was changed.' };
  }

  const submitted = assignmentsFingerprint(submittedAssignments);
  if (submitted !== artifact.fingerprint) {
    return {
      ok: false, code: PLAN_REFUSALS.ALTERED_PLAN, artifact,
      message: 'The plan being approved is not the plan HSF worked out — a driver, a stop, ' +
        'or the order of the stops has changed since it was shown. Nothing was changed. ' +
        'Open ROUTES again, or use MANUAL ARRANGEMENT if you meant to change it.',
      server_fingerprint: artifact.fingerprint, submitted_fingerprint: submitted
    };
  }
  if (claimedFingerprint !== artifact.fingerprint) {
    return {
      ok: false, code: PLAN_REFUSALS.ALTERED_PLAN, artifact,
      message: 'The app and HSF disagree about which plan is on screen. Nothing was changed. ' +
        'Open ROUTES again.',
      server_fingerprint: artifact.fingerprint, claimed_fingerprint: claimedFingerprint
    };
  }

  let eligible = [];
  try { eligible = JSON.parse(artifact.eligible_json || '[]'); } catch { eligible = []; }
  let assignments = [];
  try { assignments = JSON.parse(artifact.assignments_json || '[]'); } catch { assignments = []; }

  return { ok: true, artifact, eligible, assignments };
}

/* Marking the artifact used goes in the same batch as the commit, so a token
   cannot be replayed even if two requests arrive at once. */
export function consumeArtifactStatement(db, token, by) {
  return db.prepare(
    `UPDATE plan_artifacts SET consumed_at = ?, consumed_by = ? WHERE plan_token = ?`
  ).bind(nowIso(), by || 'operator', token);
}

/* RETENTION. Every ROUTES refresh inserts an artifact and every approval a CAS
   row; unbounded, that is a slow leak. Pruned opportunistically from the plan
   GET handler:

     * artifacts EXPIRED more than an hour ago — verification refuses EXPIRED
       tokens at ten minutes, so nothing in flight can still use one;
     * artifacts CONSUMED more than seven days ago — plan_commits holds the
       durable approval evidence, the artifact is only the in-flight copy;
     * plan_cas rows older than seven days — the trigger has already done its
       job by then; the row is a receipt.

   Statements, not awaits, so the caller can batch them with the insert of the
   new artifact — one round trip, and the prune rides the same transaction. */
export function retentionStatements(db) {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  return [
    db.prepare(`DELETE FROM plan_artifacts WHERE consumed_at IS NULL AND expires_at < ?`)
      .bind(hourAgo),
    db.prepare(`DELETE FROM plan_artifacts WHERE consumed_at IS NOT NULL AND consumed_at < ?`)
      .bind(weekAgo),
    db.prepare(`DELETE FROM plan_cas WHERE created_at < ?`).bind(weekAgo)
  ];
}

/* The compare-and-swap row. Its trigger aborts the whole batch if the revision
   moved, which is what actually closes the race a re-read only narrows. */
export function casStatement(db, { date, dataMode = 'PRODUCTION', expectedRevision,
                                   expectedDateRevision, token }) {
  /* BOTH components, always. An omitted date component binds NULL, and the
     0017 trigger treats NULL as -1 — which matches nothing, so a stale caller
     that predates the composite scope fails closed instead of skipping half
     the assertion. */
  return db.prepare(
    `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, expected_date_rev,
                           plan_token, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('cas'), date, dataMode, expectedRevision,
    expectedDateRevision ?? null, token || null, nowIso());
}
