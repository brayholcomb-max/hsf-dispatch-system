/* /api/operator/practice — GUIDED TUTORIAL.
   ==========================================

   NOT Practice Mode. Not a rehearsal. The name matters, so it is written at the
   top of the file the way it is written on the screen.

   WHAT IT IS. A guided walkthrough with an isolated sandbox behind it: real
   orders, drivers and a truck, all labelled PRACTICE and owned by the session,
   that Harlan can look at and poke while the tutorial explains what each control
   really does and — the part that matters — what it does not do.

   WHAT IT IS NOT, AND WHY. 5.0H.4 called this Practice Mode and had the server
   perform each business action when Harlan tapped "I DID THIS ONE". An audit
   called that what it is: a checklist that watches itself. Doing it properly
   means Harlan operating the real TODAY, ORDERS, ROUTES and MONEY controls
   against practice data — and that needs the whole Operator interface to have a
   practice scope, with plan artifacts, the CAS revision and the commit path all
   carrying PRACTICE identity. It is a pass of its own.

   Rather than ship something that behaves like a rehearsal and is not one, this
   is honestly labelled, and FULL OPERATOR APP READY stays blocked on Harlan
   doing a controlled rehearsal against real controls.

   WHAT WAS FIXED HERE ANYWAY, because it was dangerous:

     * OWNERSHIP. Rows were found by display-name prefix (`PRACTICE — Casey%`),
       by date, or by `data_mode` alone. RESET therefore deleted every
       Operator's practice drivers and trucks, not just this session's. Every
       row a session creates is now registered in `practice_owned_rows`, and
       RESET works from that table alone.
     * ORPHANS. Starting a new session marked the old one reset and left its
       rows behind. A new session now clears the previous one first, in the same
       transaction.
     * LEAKAGE. Practice orders had no data_mode filter in the planner, so one
       could have been planned onto a real driver's route. Fixed in plan.js;
       proven by test.

     GET                      → where you are, what each control really does
     POST { action: 'START' } → build the sandbox (resets any previous session)
     POST { action: 'RESET' } → remove this session and everything it owns */

import { handler, ok, badRequest, fail, readJson, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, auditStatement } from '../../_lib/db.mjs';
import { acknowledgmentCard } from '../../_lib/acknowledgment.mjs';

/* Ten things worth understanding before a Saturday. Each says what the control
   really does AND what it does not do — the second half being what stops a
   wrong assumption becoming a habit. */
export const STEPS = [
  { id: 'ORDER_ARRIVES', title: 'An order arrives',
    where: 'ORDERS',
    what: 'Three practice orders are waiting: one complete, one with no phone, one with no address.',
    really: 'HSF reads the order sheets every minute and writes the order here.',
    not: 'It does NOT tell the customer anything, and it does not book a day.' },
  { id: 'ACKNOWLEDGE', title: 'Tell them you got it',
    where: 'ORDERS → ACKNOWLEDGE',
    what: 'Open the complete one. Read the SUGGESTED DRAFT and try all three wordings.',
    really: 'Tapping I SENT THIS TEXT records that YOU sent it, with the time and your name.',
    not: 'HSF does NOT send the text — you send it from Google Voice or Messages. ' +
      'And it says nothing about Saturday, a window, or an ETA.' },
  { id: 'MISSING_PHONE', title: 'No phone number',
    where: 'ORDERS',
    what: 'Open the one with no phone.',
    really: 'There is no send action at all, and PHONE NEEDED where the button would be.',
    not: 'It does NOT show a disabled button that looks like it might work.' },
  { id: 'MISSING_ADDRESS', title: 'No address',
    where: 'ORDERS → edit',
    what: 'Open the one with no address and add one.',
    really: 'An order can exist without an address — better than an invented one.',
    not: 'HSF will NOT guess, and will not quietly leave the order out of the day.' },
  { id: 'AVAILABILITY', title: 'Ask who can work',
    where: 'ROUTES → AVAILABILITY',
    what: 'Start the check, copy the message, record an answer.',
    really: 'It marks the preferred drivers WAITING FOR REPLY and gives you the text.',
    not: 'It does NOT send the group text. You send that in the group chat.' },
  { id: 'DRIVER_UNAVAILABLE', title: 'Somebody drops out',
    where: 'ROUTES → AVAILABILITY',
    what: 'Mark a driver NOT AVAILABLE after a plan is on screen.',
    really: 'The planning revision moves, and the plan on screen becomes stale.',
    not: 'That old plan can NOT then be approved — you get REPLAN REQUIRED. And ' +
      'putting a stop on somebody is NOT them agreeing to work.' },
  { id: 'PLAN_AND_APPROVE', title: 'Approve the day',
    where: 'ROUTES',
    what: 'Read the CAPACITY DRAFT banner. Switch between HSF’S DRAFT and YOUR ARRANGEMENT.',
    really: 'APPROVE & SEND commits every route together, or none of them.',
    not: 'The stop ORDER has NOT been checked against a map. That part is your job.' },
  { id: 'DRIVER_GETS_IT', title: 'Did it reach the phone?',
    where: 'ROUTES → the route',
    what: 'Look at the delivery state on an approved route.',
    really: 'DOWNLOADED means that exact version was pulled by a device.',
    not: 'A paired phone does NOT mean the route arrived, and downloaded does not ' +
      'mean anyone has read it.' },
  { id: 'MONEY', title: 'Make the money right',
    where: 'MONEY',
    what: 'Look at a cash stop and an electronic one.',
    really: 'Cash counted at the door reconciles. Electronic money stays UNCONFIRMED.',
    not: 'HSF does NOT see your bank or Venmo, and will never mark money received ' +
      'because a driver said so.' },
  { id: 'PROBLEM_AND_CLOSEOUT', title: 'Something goes wrong, then you close the day',
    where: 'TODAY → MONEY',
    what: 'A customer problem appears on TODAY in the driver’s own words.',
    really: 'It waits for a person. Unexplained money stays OUT of the revenue total.',
    not: 'HSF does NOT resolve it or contact the customer, and a total you cannot ' +
      'explain is worse than no total.' }
];

async function currentSession(db, operatorId) {
  return db.prepare(
    `SELECT * FROM practice_sessions
      WHERE operator_id = ? AND reset_at IS NULL
      ORDER BY started_at DESC LIMIT 1`
  ).bind(operatorId).first();
}

/* Every row a session creates is registered here. Nothing is ever found by
   name, by date, or by data_mode alone again. */
function ownStatement(db, sessionId, table, rowId) {
  return db.prepare(
    `INSERT INTO practice_owned_rows (id, session_id, table_name, row_id, created_at)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(table_name, row_id) DO NOTHING`
  ).bind(newId('own'), sessionId, table, rowId, nowIso());
}

/* Removing a session: driven entirely by the ownership table, deepest first so
   nothing is orphaned by a foreign key. */
const DELETE_ORDER = [
  'completion_events', 'payment_status', 'route_downloads', 'route_stops',
  'routes', 'communication_events', 'operator_obligations', 'driver_availability',
  'orders', 'trucks', 'drivers'
];

/* REMOVAL IS ONE TRANSACTION, BUILT AS STATEMENTS.

   5.0H.5's release notes said "reset is one transaction" while removeSession
   ran one DELETE per table in separate calls, then deleted ownership, then
   marked the session, then audited — four-plus transactions wearing one name.
   A failure in the middle left a sandbox half-deleted with its ownership
   partly gone, which is exactly the orphaned state the ownership table exists
   to prevent.

   Now this returns { statements, tables }: every owned-row DELETE (deepest
   first), the ownership DELETE, the session reset, and the removal audit — for
   the caller to put in ONE db.batch, alone for RESET or alongside the new
   sandbox for START, so replacing a session can never leave a half-removed old
   one or a half-created new one. `tables` maps statement positions to table
   names so the caller can report per-table counts from the batch results. */
function removalStatements(db, sessionId, actorId, owned) {
  const byTable = new Map();
  for (const r of owned) {
    if (!byTable.has(r.table_name)) byTable.set(r.table_name, []);
    byTable.get(r.table_name).push(r.row_id);
  }

  const statements = [];
  const tables = [];
  for (const table of DELETE_ORDER) {
    const ids = byTable.get(table) || [];
    if (!ids.length) continue;
    /* payment_status is keyed on route_stop_id; everything else on id. */
    const keyCol = table === 'payment_status' ? 'route_stop_id' : 'id';
    statements.push(db.prepare(
      `DELETE FROM ${table} WHERE ${keyCol} IN (${ids.map(() => '?').join(',')})`
    ).bind(...ids));
    tables.push(table);
  }

  statements.push(db.prepare(`DELETE FROM practice_owned_rows WHERE session_id = ?`).bind(sessionId));
  tables.push('practice_owned_rows');
  statements.push(db.prepare(`UPDATE practice_sessions SET reset_at = ? WHERE id = ?`)
    .bind(nowIso(), sessionId));
  tables.push(null);
  statements.push(auditStatement(db, {
    actorType: 'OPERATOR', actorId, action: 'PRACTICE_SESSION_REMOVED',
    entityType: 'practice_session', entityId: sessionId,
    after: { tables: tables.filter(Boolean) }
  }));
  tables.push(null);

  return { statements, tables };
}

/* MEASURED, NOT ASSUMED: `meta.changes` IS PER-STATEMENT ON THIS PATH.

   An audit flagged this as reading a cumulative total as if it were a
   per-statement count — the behaviour this project recorded in 5.0H.19 and
   chunks around elsewhere. So it was measured rather than argued. For this
   batch D1 returns [3, 1, 2, 6] against [orders, trucks, drivers,
   practice_owned_rows]: three orders, one truck, two drivers, and six owned-row
   markers, which is 3+1+2 rows in that table and not a running total. These are
   the per-statement counts, and reading them directly is correct.

   The differencing "fix" was written, run, and reported 1 driver where 2 were
   deleted — which is how this note came to exist. Left as it is, with what was
   observed written down, so the next person does not redo the same experiment.

   Nothing downstream acts on these numbers; they are the audit record of what a
   practice reset destroyed. `tests/backend/tutorial-isolation.test.mjs` asserts
   them against known fixture counts, which is what would catch a real change in
   D1's behaviour here. */
function removedCounts(tables, batchResults, offset = 0) {
  const removed = {};
  tables.forEach((t, i) => {
    if (!t || t === 'practice_owned_rows') return;
    const r = batchResults[offset + i];
    removed[t] = (r && r.meta && r.meta.changes) || 0;
  });
  return removed;
}

async function ownedRows(db, sessionId) {
  const { results = [] } = await db.prepare(
    `SELECT table_name, row_id FROM practice_owned_rows WHERE session_id = ?`
  ).bind(sessionId).all();
  return results;
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const operatorId = (actor && actor.identity) || 'operator';

  const session = await currentSession(db, operatorId);

  const owned = session ? await db.prepare(
    `SELECT table_name, COUNT(*) AS n FROM practice_owned_rows
      WHERE session_id = ? GROUP BY table_name`
  ).bind(session.id).all() : { results: [] };

  let card = null;
  if (session && session.order_id) {
    const order = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(session.order_id).first();
    if (order) card = await acknowledgmentCard(db, order);
  }

  return ok({
    /* Said in the payload, not only on the screen, so no caller can describe
       this as something it is not. */
    feature: 'GUIDED_TUTORIAL',
    is_practice_mode: false,
    is_rehearsal: false,
    honest_label: 'GUIDED TUTORIAL',
    what_it_does: 'Explains what each Operator control really does, with an isolated ' +
      'sandbox of practice orders to look at while you read.',
    what_it_does_not_do: 'It does NOT carry an order through TODAY, ORDERS, ROUTES and ' +
      'MONEY using the real controls. Practice data is deliberately kept out of the ' +
      'planner, so a practice day cannot be approved from the ROUTES screen. A real ' +
      'rehearsal needs a practice scope through the whole Operator app, and that is ' +
      'not built yet.',
    readiness_impact: 'FULL OPERATOR APP READY stays blocked on a controlled rehearsal ' +
      'with real controls and one supervised delivery day.',

    started: !!session,
    session_id: session ? session.id : null,
    started_at: session ? session.started_at : null,
    order_id: session ? session.order_id : null,
    acknowledgment_card: card,
    steps: STEPS,
    step_count: STEPS.length,
    sandbox_rows: (owned.results || []).reduce((acc, r) => {
      acc[r.table_name] = Number(r.n); return acc;
    }, {}),
    safety: {
      writes_production: false,
      sends_messages: false,
      creates_driver_devices: false,
      reaches_production_plans: false,
      data_mode: 'PRACTICE',
      reset_scope: 'THIS SESSION ONLY, by ownership record',
      note: 'Every row is registered to this session and removed by RESET. Another ' +
        'Operator with a session open at the same time is untouched.'
    }
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const operatorId = (actor && actor.identity) || 'operator';
  const body = (await readJson(context.request)) || {};
  const action = String(body.action || '').toUpperCase();
  const ts = nowIso();

  if (action === 'START') {
    /* A previous session is REMOVED, not merely marked reset. Marking it left
       its rows behind for ever, and the next reset could not find them. */
    const previous = await currentSession(db, operatorId);
    const removal = previous
      ? removalStatements(db, previous.id, operatorId, await ownedRows(db, previous.id))
      : { statements: [], tables: [] };

    const sessionId = newId('prc');
    const orderId = newId('ord');
    const noPhoneId = newId('ord');
    const noAddressId = newId('ord');
    const driverId = newId('drv');
    const driver2Id = newId('drv');
    const truckId = newId('trk');

    const rows = [
      db.prepare(
        `INSERT INTO practice_sessions
           (id, operator_id, step, state_json, started_at, order_id, driver_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(sessionId, operatorId, STEPS[0].id, JSON.stringify({}), ts, orderId, driverId),

      db.prepare(
        `INSERT INTO orders
           (id, canonical_key, customer_name, phone, address, package, service,
            order_status, requested_date, data_mode, practice_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'SOPHOMORE', 'STACKED', 'NEW', NULL, 'PRACTICE', ?, ?, ?)`
      ).bind(orderId, 'practice:' + sessionId + ':1',
        'PRACTICE — Riley Bennett', '(555) 010-0101', '14 Practice Lane', sessionId, ts, ts),

      db.prepare(
        `INSERT INTO orders
           (id, canonical_key, customer_name, phone, address, package, service,
            order_status, requested_date, data_mode, practice_session_id, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, 'JUNIOR', 'DUMPED', 'NEW', NULL, 'PRACTICE', ?, ?, ?)`
      ).bind(noPhoneId, 'practice:' + sessionId + ':2',
        'PRACTICE — No Phone Nolan', '22 Practice Lane', sessionId, ts, ts),

      db.prepare(
        `INSERT INTO orders
           (id, canonical_key, customer_name, phone, address, package, service,
            order_status, requested_date, data_mode, practice_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', 'FRESHMAN', 'STACKED', 'NEW', NULL, 'PRACTICE', ?, ?, ?)`
      ).bind(noAddressId, 'practice:' + sessionId + ':3',
        'PRACTICE — Address Pending Avery', '(555) 010-0103', sessionId, ts, ts),

      db.prepare(
        `INSERT INTO drivers (id, display_name, driver_tier, training_status, active,
           preferred_group, practice_session_id, created_at, updated_at)
         VALUES (?, ?, 1, 'READY', 1, 1, ?, ?, ?)`
      ).bind(driverId, 'PRACTICE — Sam Driver', sessionId, ts, ts),

      db.prepare(
        `INSERT INTO drivers (id, display_name, driver_tier, training_status, active,
           preferred_group, practice_session_id, created_at, updated_at)
         VALUES (?, ?, 1, 'READY', 1, 1, ?, ?, ?)`
      ).bind(driver2Id, 'PRACTICE — Casey Driver', sessionId, ts, ts),

      db.prepare(
        /* 5.0H.12: a capacity number needs evidence to go with it, enforced by
           the 0020 triggers. A practice truck is an explicit estimate, and the
           note says so — a sandbox must not teach a habit the real app refuses. */
        `INSERT INTO trucks (id, driver_id, name, capacity_juniors, capacity_source,
           capacity_evidence, evidence_note, entered_by, entered_at,
           active, practice_session_id, created_at, updated_at)
         VALUES (?, ?, 'PRACTICE — Blue truck', 3, 'ESTIMATED',
                 'ESTIMATED', 'Practice fixture: three junior-equivalents, not a real truck',
                 'OPERATOR', ?, 1, ?, ?, ?)`
      ).bind(truckId, driverId, ts, sessionId, ts, ts),

      /* Ownership, written in the same transaction as the rows themselves. A
         row that exists without an ownership record is a row RESET cannot find. */
      ownStatement(db, sessionId, 'orders', orderId),
      ownStatement(db, sessionId, 'orders', noPhoneId),
      ownStatement(db, sessionId, 'orders', noAddressId),
      ownStatement(db, sessionId, 'drivers', driverId),
      ownStatement(db, sessionId, 'drivers', driver2Id),
      ownStatement(db, sessionId, 'trucks', truckId)
    ];

    rows.push(auditStatement(db, {
      actorType: 'OPERATOR', actorId: operatorId, action: 'TUTORIAL_START',
      entityType: 'practice_session', entityId: sessionId,
      after: { orders: 3, drivers: 2, trucks: 1, replaced_session: previous ? previous.id : null }
    }));

    /* ONE transaction: the old sandbox's removal, the new sandbox, its
       ownership, and both audits. A failure anywhere leaves the old session
       fully intact and no trace of the new one — proven by the injection
       below, not asserted by this comment. */
    const statements = removal.statements.concat(rows);

    /* Mid-batch failure injection, same discipline as plan.js: only with an
       Operator token AND the explicit header, never otherwise. */
    const injectHeader = testControlsEnabled(context.env)
      ? context.request.headers.get('X-HSF-Test-Fail-At') : null;
    const injectAt = injectHeader === null ? NaN : Number(injectHeader);
    if (injectHeader !== null && Number.isFinite(injectAt) && injectAt >= 0) {
      statements.splice(Math.min(injectAt, statements.length), 0, db.prepare(
        `INSERT INTO orders (id, canonical_key, customer_name, order_status, created_at, updated_at)
         VALUES (NULL, NULL, NULL, NULL, NULL, NULL)`
      ));
    }

    let batchResults;
    try {
      batchResults = await db.batch(statements);
    } catch (err) {
      return fail(500, 'TUTORIAL_START_FAILED',
        'The tutorial did not start. Nothing was changed — the previous sandbox (if any) ' +
        'is exactly as it was, and no new rows exist. ' + String((err && err.message) || err),
        { started: false });
    }
    const cleared = previous ? removedCounts(removal.tables, batchResults) : null;

    return ok({
      started: true, session_id: sessionId, order_id: orderId,
      cleared_previous: cleared,
      steps: STEPS,
      note: 'A sandbox of three practice orders, two practice drivers and a truck. ' +
        'All labelled PRACTICE, all owned by this session, none of it reachable from ' +
        'the planner.'
    });
  }

  if (action === 'RESET') {
    const session = await currentSession(db, operatorId);
    if (!session) return badRequest('There is no tutorial session to reset.');
    const removal = removalStatements(db, session.id, operatorId, await ownedRows(db, session.id));

    const injectHeader = testControlsEnabled(context.env)
      ? context.request.headers.get('X-HSF-Test-Fail-At') : null;
    const injectAt = injectHeader === null ? NaN : Number(injectHeader);
    if (injectHeader !== null && Number.isFinite(injectAt) && injectAt >= 0) {
      removal.statements.splice(Math.min(injectAt, removal.statements.length), 0, db.prepare(
        `INSERT INTO orders (id, canonical_key, customer_name, order_status, created_at, updated_at)
         VALUES (NULL, NULL, NULL, NULL, NULL, NULL)`
      ));
    }

    let batchResults;
    try {
      batchResults = await db.batch(removal.statements);
    } catch (err) {
      return fail(500, 'TUTORIAL_RESET_FAILED',
        'The reset did not happen. The sandbox is exactly as it was — removal is one ' +
        'transaction, so there is no such thing as half-reset. ' + String((err && err.message) || err),
        { reset: false });
    }
    const removed = removedCounts(removal.tables, batchResults);
    return ok({ reset: true, session_id: session.id, removed,
      note: 'Only rows this session owned were removed. Another Operator with a session ' +
        'open at the same time is untouched.' });
  }

  if (action === 'ADVANCE') {
    /* Deliberately gone. It performed the business action on the server and then
       ticked the box, which is what made "Practice Mode" a false name. */
    return badRequest(
      'This is a GUIDED TUTORIAL, not Practice Mode. It explains what each control does; ' +
      'it does not do it for you. Read the step, then use the real screens — and note that ' +
      'practice orders are deliberately kept out of the planner, so a practice day cannot ' +
      'be approved from ROUTES yet.',
      { feature: 'GUIDED_TUTORIAL', removed_action: 'ADVANCE' });
  }

  return badRequest('action must be START or RESET');
});
