/* /api/operator/export-business-data — Harlan's copy of his own business.

   The point is not a backup. HSF already has backups. The point is that the
   business's records belong to the owner and must be readable WITHOUT this
   application, by a person, in a spreadsheet, forever — including on the day
   somebody decides to stop using HSF software entirely.

   So this returns plain CSV files and a README written for a person, not an
   engineer. No IDs to decode, no schema knowledge required, no jargon.

     GET /api/operator/export-business-data          → JSON manifest + files
     GET /api/operator/export-business-data?file=orders.csv → one CSV

   AUTHENTICATED. A URL that hands out the whole customer list is not a feature,
   and every request is written to the audit log. */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit, nowIso, dollarStringFromCents } from '../../_lib/db.mjs';

/* RFC4180: quote everything, double internal quotes. A customer called
   O'Brien, an address with a comma and a note with a newline all have to
   survive the trip into Excel. */
function csvCell(v) {
  if (v === null || v === undefined) return '';
  return '"' + String(v).replace(/"/g, '""') + '"';
}
function toCsv(rows, columns) {
  const head = columns.map((c) => csvCell(c.header)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(c.get(r))).join(',')).join('\n');
  return head + '\n' + body + (body ? '\n' : '');
}
const money = (c) => (c === null || c === undefined) ? '' : dollarStringFromCents(c);

/* Every file HSF exports, and the query behind it. Money is written as dollars
   with two decimals — the database keeps integer cents so nothing is ever lost
   to rounding, and a spreadsheet wants dollars. */
const FILES = {
  /* 5.0H.37 — the capacity story, in three files a person can read.

     Where a truck's number came from is the question somebody will ask first
     when a plan looks wrong, and until now the only way to answer it was to
     open the database. */
  'trucks-and-capacity.csv': {
    what: 'Each truck, what it is believed to hold, and exactly why.',
    sql: `SELECT t.*, d.display_name AS driver_name
            FROM trucks t LEFT JOIN drivers d ON d.id = t.driver_id
           WHERE t.active = 1 ORDER BY d.display_name`,
    columns: [
      { header: 'driver', get: (r) => r.driver_name },
      { header: 'truck', get: (r) => [r.year, r.make, r.model, r.trim].filter(Boolean).join(' ') },
      { header: 'cab_style', get: (r) => r.cab_style || 'UNKNOWN' },
      { header: 'bed', get: (r) => r.bed_description || 'UNKNOWN' },
      { header: 'maker_box_cubic_feet_to_the_rails', get: (r) => r.rail_level_box_cuft },
      { header: 'juniors_if_only_filled_to_the_rails', get: (r) => r.rail_level_je },
      { header: 'how_high_we_stack_it_inches', get: (r) => r.stack_height_in },
      { header: 'cubic_feet_we_actually_fill', get: (r) => r.hsf_envelope_cuft },
      { header: 'where_that_volume_came_from', get: (r) => r.model_box_source },
      { header: 'calculated_juniors_raw', get: (r) => r.model_capacity_je },
      { header: 'calculated_juniors_for_planning', get: (r) => r.model_planning_je },
      { header: 'capacity_model_version', get: (r) => r.capacity_model_rev },
      { header: 'how_it_was_worked_out', get: (r) => r.capacity_method },
      { header: 'a_real_load_this_big_fitted', get: (r) => r.observed_lower_je },
      { header: 'a_real_load_this_big_did_not_fit', get: (r) => r.observed_upper_je },
      { header: 'how_well_we_know_it', get: (r) => r.capacity_evidence },
      { header: 'owner_or_measured_juniors', get: (r) => r.capacity_juniors },
      { header: 'explanation', get: (r) => r.evidence_note }
    ]
  },
  'capacity-evidence.csv': {
    what: 'Every real load that taught us something about a truck. Never edited.',
    sql: `SELECT c.*, d.display_name AS driver_name
            FROM capacity_observations c
            LEFT JOIN drivers d ON d.id = c.driver_id
           ORDER BY c.observed_at`,
    columns: [
      { header: 'when', get: (r) => r.observed_at },
      { header: 'driver', get: (r) => r.driver_name },
      { header: 'what_happened', get: (r) =>
        r.kind === 'LOAD_FIT' ? 'this much fitted' : 'this much did not fit' },
      { header: 'juniors', get: (r) => r.je },
      { header: 'delivery_date', get: (r) => r.delivery_date },
      { header: 'counted_towards_capacity', get: (r) => (r.eligible ? 'yes' : 'no') },
      { header: 'if_not_why_not', get: (r) => r.ineligible_why },
      { header: 'note', get: (r) => r.note }
    ]
  },
  'go-live.csv': {
    what: 'The day the app went from being set up to being used.',
    sql: `SELECT * FROM go_live_cutover ORDER BY cutover_at`,
    columns: [
      { header: 'went_live', get: (r) => r.cutover_at },
      { header: 'who', get: (r) => r.actor },
      { header: 'orders_already_handled_before_this', get: (r) => r.pre_cutover_order_count },
      { header: 'orders_left_needing_work', get: (r) => r.active_orders_after },
      { header: 'money_captured', get: (r) => money(r.captured_cents) },
      { header: 'money_received', get: (r) => money(r.received_cents) },
      { header: 'money_outstanding', get: (r) => money(r.outstanding_cents) },
      { header: 'expenses_recorded_so_far', get: (r) => money(r.recorded_expense_cents) },
      { header: 'complete_expense_records_start', get: (r) => r.expense_capture_starts },
      { header: 'capacity_model_version', get: (r) => r.capacity_model_rev },
      { header: 'road_aware', get: (r) => r.road_aware },
      { header: 'note', get: (r) => r.note }
    ]
  },
  /* 5.0H.40 — what real Saturdays measured, and what was set aside.

     Two files rather than one, because "here is the evidence" and "here is
     what was thrown out and why" are different questions and the second is the
     one that tells you whether to believe the first. */
  'operations-actuals.csv': {
    what: 'How long real deliveries actually took, against what was planned.',
    sql: `SELECT l.*, d.display_name AS driver_name
            FROM learning_observations l
            LEFT JOIN drivers d ON d.id = l.driver_id
           WHERE l.quality = 'ELIGIBLE'
           ORDER BY l.delivery_date DESC, l.created_at DESC`,
    columns: [
      { header: 'date', get: (r) => r.delivery_date },
      { header: 'what_was_measured', get: (r) =>
        r.metric === 'SERVICE_MINUTES' ? 'time at the customer'
        : r.metric === 'LOAD_MINUTES' ? 'time loading at the barn'
        : 'whole paid day' },
      { header: 'package_or_scope', get: (r) => r.subject },
      { header: 'driver', get: (r) => r.driver_name },
      { header: 'minutes_actual', get: (r) => r.observed_value },
      { header: 'minutes_planned', get: (r) => r.planned_value },
      { header: 'difference', get: (r) =>
        (r.planned_value === null || r.planned_value === undefined) ? ''
          : Math.round((r.observed_value - r.planned_value) * 10) / 10 },
      { header: 'order_id', get: (r) => r.order_id },
      { header: 'source_events', get: (r) => r.source_event_ids }
    ]
  },
  'learning-evidence.csv': {
    what: 'Every measurement, including the ones set aside, and exactly why.',
    sql: `SELECT l.*, d.display_name AS driver_name
            FROM learning_observations l
            LEFT JOIN drivers d ON d.id = l.driver_id
           ORDER BY l.delivery_date DESC, l.created_at DESC`,
    columns: [
      { header: 'date', get: (r) => r.delivery_date },
      { header: 'what_was_measured', get: (r) => r.metric },
      { header: 'package_or_scope', get: (r) => r.subject },
      { header: 'driver', get: (r) => r.driver_name },
      { header: 'minutes', get: (r) => r.observed_value },
      { header: 'minutes_planned', get: (r) => r.planned_value },
      { header: 'counted_towards_standards', get: (r) => (r.quality === 'ELIGIBLE' ? 'yes' : 'no') },
      { header: 'status', get: (r) => r.quality },
      { header: 'if_not_counted_why', get: (r) => r.quality_reason },
      { header: 'where_it_came_from', get: (r) => r.environment },
      { header: 'anybody_reviewed_it', get: (r) => r.review_outcome || '' },
      { header: 'source_events', get: (r) => r.source_event_ids }
    ]
  },
  'past-deliveries.csv': {
    what: 'Deliveries that happened outside the app and were recorded by hand.',
    sql: `SELECT p.*, o.customer_name FROM past_deliveries p
            LEFT JOIN orders o ON o.id = p.order_id ORDER BY p.delivered_on DESC`,
    columns: [
      { header: 'delivered_on', get: (r) => r.delivered_on },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'amount', get: (r) => money(r.amount_cents) },
      { header: 'paid', get: (r) => r.payment_state },
      { header: 'money_was_already_on_file', get: (r) => (r.matched_existing ? 'yes' : 'no') },
      { header: 'why_recorded_by_hand', get: (r) => r.reason },
      { header: 'recorded_by', get: (r) => r.recorded_by },
      { header: 'recorded_at', get: (r) => r.recorded_at }
    ]
  },
  'orders.csv': {
    what: 'Every order, including archived history.',
    sql: `SELECT o.id, o.customer_name, o.phone, o.email, o.address, o.package, o.service,
                 o.custom_pieces, o.amount_due_cents, o.quoted_amount_cents, o.order_status,
                 o.requested_date, o.planned_date, o.time_window, o.time_commitment,
                 o.placement_access, o.notes, o.payment_preference,
                 o.archived_at, o.archive_reason, o.created_at, o.fill_mode
            FROM orders o ORDER BY o.created_at`,
    columns: [
      { header: 'order_id', get: (r) => r.id },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'phone', get: (r) => r.phone },
      { header: 'email', get: (r) => r.email },
      { header: 'address', get: (r) => r.address },
      { header: 'package', get: (r) => r.package },
      { header: 'stacked_or_dumped', get: (r) => r.service },
      { header: 'custom_pieces', get: (r) => r.custom_pieces },
      /* FILL_SPACE (0082): custom_pieces is then a planning estimate, not the quantity ordered. */
      { header: 'fill_mode', get: (r) => r.fill_mode || '' },
      { header: 'amount_due', get: (r) => money(r.amount_due_cents) },
      { header: 'price_customer_was_quoted', get: (r) => money(r.quoted_amount_cents) },
      { header: 'status', get: (r) => r.order_status },
      { header: 'requested_date', get: (r) => r.requested_date },
      { header: 'planned_date', get: (r) => r.planned_date },
      { header: 'time_preference', get: (r) => r.time_window },
      { header: 'promised_time', get: (r) => r.time_commitment },
      { header: 'where_to_put_it', get: (r) => r.placement_access },
      { header: 'notes', get: (r) => r.notes },
      { header: 'payment_preference', get: (r) => r.payment_preference },
      { header: 'archived_as_history', get: (r) => r.archived_at ? 'YES' : 'no' },
      { header: 'archive_reason', get: (r) => r.archive_reason },
      { header: 'created_at_utc', get: (r) => r.created_at }
    ]
  },
  'order_items.csv': {
    what: 'The package lines on each order. A mixed order has more than one row.',
    sql: `SELECT i.id, i.order_id, o.customer_name, i.package, i.quantity, i.custom_pieces, i.seq,
                 CASE WHEN i.package = 'CUSTOM' THEN o.fill_mode END AS fill_mode
            FROM order_items i LEFT JOIN orders o ON o.id = i.order_id ORDER BY i.order_id, i.seq`,
    columns: [
      { header: 'order_id', get: (r) => r.order_id },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'package', get: (r) => r.package },
      { header: 'quantity', get: (r) => r.quantity },
      { header: 'custom_pieces', get: (r) => r.custom_pieces },
      { header: 'fill_mode', get: (r) => r.fill_mode || '' },
      { header: 'line_number', get: (r) => r.seq }
    ]
  },
  'drivers.csv': {
    what: 'The crew.',
    sql: `SELECT id, display_name, active, created_at FROM drivers ORDER BY display_name`,
    columns: [
      { header: 'driver_id', get: (r) => r.id },
      { header: 'name', get: (r) => r.display_name },
      { header: 'active', get: (r) => r.active ? 'YES' : 'no' },
      { header: 'added_at_utc', get: (r) => r.created_at }
    ]
  },
  'trucks.csv': {
    what: 'The trucks. Note that what a truck IS and what it can CARRY are two different columns.',
    sql: `SELECT t.id, d.display_name AS driver, t.name, t.year, t.make, t.model, t.trim,
                 t.cab_style, t.bed_description, t.capacity_juniors, t.capacity_evidence, t.active
            FROM trucks t LEFT JOIN drivers d ON d.id = t.driver_id ORDER BY d.display_name`,
    columns: [
      { header: 'driver', get: (r) => r.driver },
      { header: 'truck', get: (r) => r.name },
      { header: 'year', get: (r) => r.year },
      { header: 'make', get: (r) => r.make },
      { header: 'model', get: (r) => r.model },
      { header: 'trim', get: (r) => r.trim },
      { header: 'cab', get: (r) => r.cab_style },
      { header: 'bed', get: (r) => r.bed_description },
      { header: 'capacity_in_juniors', get: (r) => r.capacity_juniors },
      { header: 'how_we_know_the_capacity', get: (r) => r.capacity_evidence },
      { header: 'active', get: (r) => r.active ? 'YES' : 'no' }
    ]
  },
  'routes.csv': {
    what: 'Each driver’s day.',
    sql: `SELECT r.id, r.route_date, d.display_name AS driver, r.status, r.version, r.created_at
            FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id ORDER BY r.route_date DESC`,
    columns: [
      { header: 'route_id', get: (r) => r.id },
      { header: 'date', get: (r) => r.route_date },
      { header: 'driver', get: (r) => r.driver },
      { header: 'status', get: (r) => r.status },
      { header: 'version', get: (r) => r.version },
      { header: 'created_at_utc', get: (r) => r.created_at }
    ]
  },
  'route_stops.csv': {
    what: 'Each delivery on each route, in order, with what it finally came to.',
    sql: `SELECT s.id, s.route_id, r.route_date, d.display_name AS driver, o.customer_name,
                 s.stop_sequence, s.load_index, s.status, s.finalized_amount_cents,
                 s.finalized_basis, s.canceled_at, s.canceled_reason
            FROM route_stops s
            LEFT JOIN routes r ON r.id = s.route_id
            LEFT JOIN drivers d ON d.id = r.driver_id
            LEFT JOIN orders o ON o.id = s.order_id
           ORDER BY r.route_date DESC, d.display_name, s.stop_sequence`,
    columns: [
      { header: 'date', get: (r) => r.route_date },
      { header: 'driver', get: (r) => r.driver },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'stop_number', get: (r) => r.stop_sequence },
      { header: 'load_number', get: (r) => r.load_index },
      { header: 'status', get: (r) => r.status },
      { header: 'final_amount', get: (r) => money(r.finalized_amount_cents) },
      { header: 'how_that_amount_was_set', get: (r) => r.finalized_basis },
      { header: 'canceled_at_utc', get: (r) => r.canceled_at },
      { header: 'cancel_reason', get: (r) => r.canceled_reason }
    ]
  },
  'revenue.csv': {
    what: 'Money earned and money received.',
    sql: `SELECT id, occurred_date, customer_name, description, amount_cents, received_cents,
                 status, payment_method, source_type, difference_cents, difference_class, note
            FROM revenue_entries ORDER BY occurred_date`,
    columns: [
      { header: 'date', get: (r) => r.occurred_date },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'description', get: (r) => r.description },
      { header: 'amount', get: (r) => money(r.amount_cents) },
      { header: 'received', get: (r) => money(r.received_cents) },
      { header: 'still_owed', get: (r) => money(Math.max(0, (r.amount_cents || 0) - (r.received_cents || 0))) },
      { header: 'status', get: (r) => r.status },
      { header: 'payment_method', get: (r) => r.payment_method },
      { header: 'where_it_came_from', get: (r) => r.source_type },
      { header: 'paid_over_the_invoice', get: (r) => money(r.difference_cents) },
      { header: 'what_that_extra_was', get: (r) => r.difference_class },
      { header: 'notes', get: (r) => r.note }
    ]
  },
  'expenses.csv': {
    what: 'What HSF spent, as entered. Not a complete cost of doing business.',
    sql: `SELECT id, occurred_at, amount_cents, description, status, void_reason,
                 original_amount_cents, correction_reason, created_by
            FROM expenses ORDER BY occurred_at DESC`,
    columns: [
      { header: 'date_utc', get: (r) => r.occurred_at },
      { header: 'amount', get: (r) => money(r.amount_cents) },
      { header: 'description', get: (r) => r.description },
      { header: 'status', get: (r) => r.status },
      { header: 'originally_entered_as', get: (r) => money(r.original_amount_cents) },
      { header: 'correction_reason', get: (r) => r.correction_reason },
      { header: 'void_reason', get: (r) => r.void_reason },
      { header: 'entered_by', get: (r) => r.created_by }
    ]
  },
  'order_sources.csv': {
    what: 'Where each order came from — which sheet and which row.',
    sql: `SELECT r.canonical_order_id, o.customer_name, r.source_label, r.sheet_name,
                 r.row_number, r.imported_at, r.review_flag, r.review_reason
            FROM raw_order_sources r LEFT JOIN orders o ON o.id = r.canonical_order_id
           ORDER BY r.imported_at DESC`,
    columns: [
      { header: 'order_id', get: (r) => r.canonical_order_id },
      { header: 'customer', get: (r) => r.customer_name },
      { header: 'came_from', get: (r) => r.source_label },
      { header: 'sheet_tab', get: (r) => r.sheet_name },
      { header: 'sheet_row', get: (r) => r.row_number },
      { header: 'imported_at_utc', get: (r) => r.imported_at },
      { header: 'needs_review', get: (r) => r.review_flag ? 'YES' : 'no' },
      { header: 'review_reason', get: (r) => r.review_reason }
    ]
  },
  'audit_log.csv': {
    what: 'Everything anyone changed, and when.',
    sql: `SELECT created_at, actor_type, actor_id, action, entity_type, entity_id
            FROM audit_log ORDER BY created_at DESC LIMIT 20000`,
    columns: [
      { header: 'when_utc', get: (r) => r.created_at },
      { header: 'who', get: (r) => r.actor_id },
      { header: 'who_type', get: (r) => r.actor_type },
      { header: 'what_happened', get: (r) => r.action },
      { header: 'to_what', get: (r) => r.entity_type },
      { header: 'record_id', get: (r) => r.entity_id }
    ]
  }
};

function readme(counts, when) {
  return `HIGH SCHOOL FIREWOOD — YOUR BUSINESS DATA
Exported ${when}

This is your copy of your own records. You do not need the HSF app, or anyone
who built it, to read any of it. Open the .csv files in Excel, Numbers or
Google Sheets.

WHAT THE FILES ARE

  orders.csv          Every order a customer ever placed, including the old
                      ones marked as history. One row per order.
  order_items.csv     What was on each order. A customer who bought a Junior
                      AND a Sophomore has two rows here and one row in orders.
  revenue.csv         Money earned and money received, per customer.
  expenses.csv        What was spent, as entered.
  drivers.csv         The crew.
  trucks.csv          The trucks.
  routes.csv          Each driver's day.
  route_stops.csv     Each delivery on each day, in the order it was driven.
  order_sources.csv   Which sheet and which row each order arrived from.
  audit_log.csv       Every change anyone made, and when.

HOW THEY FIT TOGETHER

  An ORDER is one customer wanting firewood.
  Its ORDER ITEMS are the packages on it.
  A ROUTE is one driver's day; its ROUTE STOPS are that day's deliveries.
  A REVENUE row is money; it names the customer.

  The "order_id" column is the same value everywhere it appears, so you can
  match rows between files with a lookup in a spreadsheet.

MONEY AND TIME

  Money is written as dollars with two decimals, e.g. 295.00. Internally the
  system stores whole cents so nothing is ever lost to rounding.

  Times ending in Z are UTC, not local time. Georgia is 4 or 5 hours behind
  depending on daylight saving. Dates like 2026-08-15 are plain calendar dates
  with no timezone.

TWO THINGS WORTH KNOWING

  In trucks.csv, "capacity_in_juniors" and "how_we_know_the_capacity" are
  deliberately separate from the make and model. A 5-ft bed is a fact about the
  truck; how much firewood fits safely is something a person has to have seen.
  Where the evidence says UNKNOWN, the system refuses to guess.

  In orders.csv, "price_customer_was_quoted" is what the customer agreed to on
  the website. "amount_due" is what HSF's own price list says. They are almost
  always identical; they are kept apart so a later price change can never
  quietly re-quote somebody.

ROW COUNTS IN THIS EXPORT

${Object.entries(counts).map(([k, v]) => '  ' + k.padEnd(22) + v).join('\n')}

WHAT IS NOT IN HERE

  No passwords, no API keys, no device tokens. Those are not business records
  and they are deliberately excluded.
`;
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const wanted = url.searchParams.get('file');
  const when = nowIso();

  if (wanted && wanted !== 'README.txt') {
    const spec = FILES[wanted];
    if (!spec) return badRequest('No such file in the export', { available: Object.keys(FILES) });
    const { results = [] } = await db.prepare(spec.sql).all();
    await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
      action: 'BUSINESS_DATA_EXPORTED', entityType: 'export', entityId: wanted,
      after: { file: wanted, rows: results.length } });
    /* WHEN A COPY WAS LAST TAKEN. System health reports this so "is anything
       backed up outside Cloudflare?" has an answer that is not a memory.
       Stamped on a real file, never on the manifest — listing what is available
       to download is not a backup. */
    await db.prepare(
      `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
            VALUES ('last_export_at', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
                                      updated_at = excluded.updated_at,
                                      updated_by = excluded.updated_by`
    ).bind(JSON.stringify({ file: wanted, rows: results.length }), when,
           (actor && actor.identity) || 'operator').run().catch(() => {});
    return new Response(toCsv(results, spec.columns), {
      headers: { 'Content-Type': 'text/csv; charset=utf-8',
                 'Content-Disposition': 'attachment; filename="' + wanted + '"' } });
  }

  const counts = {};
  const files = {};
  for (const [name, spec] of Object.entries(FILES)) {
    const { results = [] } = await db.prepare(spec.sql).all();
    counts[name] = results.length;
    files[name] = { what: spec.what, rows: results.length,
                    url: '/api/operator/export-business-data?file=' + encodeURIComponent(name) };
  }

  if (wanted === 'README.txt') {
    return new Response(readme(counts, when),
      { headers: { 'Content-Type': 'text/plain; charset=utf-8',
                   'Content-Disposition': 'attachment; filename="README.txt"' } });
  }

  await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
    action: 'BUSINESS_DATA_EXPORTED', entityType: 'export', entityId: 'manifest',
    after: { files: Object.keys(FILES).length } });

  return ok({
    exported_at: when,
    files,
    readme_url: '/api/operator/export-business-data?file=README.txt',
    note: 'Every file is a plain CSV that opens in any spreadsheet. No passwords ' +
          'or API keys are included.'
  });
});
