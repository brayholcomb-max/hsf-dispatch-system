/* GET /api/operator/export?entity=...&format=json|csv

   RAW DATA FIRST. One operator-only export per entity so the history can be fed
   to AI later without database archaeology. Append-only tables export as-is;
   nothing is aggregated or "cleaned" on the way out.

   entity ∈ orders | raw_order_sources | communication_events | route_stops |
            completion_events | payment_status | reconciliation_events |
            exceptions | driver_availability | plan_versions | review_events |
            review_matches | driver_bonuses | photo_assets | standards_revisions |
            audit_log | ALL (returns the manifest of what is available) */

import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';

/* TABLES THAT MAY BE COUNTED BUT NEVER DUMPED (5.0H.70).
 *
 * Each of these holds a credential or a raw trace: a device token, a pairing
 * code, a push endpoint, somebody's location history. "How many" is a fair
 * question about all of them; "show me" is not. The reason is recorded beside
 * each one so a later reader does not have to guess whether the omission was
 * deliberate. */
const COUNT_ONLY = {
  driver_devices: 'holds device token hashes',
  operator_devices: 'holds device token hashes',
  driver_pair_requests: 'holds pairing nonces',
  operator_pair_requests: 'holds pairing nonces',
  push_subscriptions: 'holds push endpoints and keys — credentials for a phone',
  /* 0105 (driver-push-1): a driver phone's alert subscription, the same kind of credential. */
  driver_push_subscriptions: 'holds a driver phone\u2019s push endpoint and keys — credentials for a phone',
  device_access_history: 'device credential history',
  driver_locations: 'raw location trace of a real person',
  driver_tracking_sessions: 'raw location trace of a real person',
  driver_live_eta: 'derived from a live location trace',
  /* 0087 (ops-lane-1): moving/stopped time per driver per day, with where the long stops were. */
  driver_location_day_summary: 'derived from a location trace (holds where a driver stopped)',

  /* INTERNAL MACHINERY. Caches, compare-and-set guards, idempotency keys and
     import staging. Counting them answers "is anything stuck in there"; the
     rows themselves are meaningless outside the code that wrote them. */
  geocode_cache: 'geocoding cache',
  /* 0110 (address-truth-1): one map lookup per distinct address; the verdict itself is on the order. */
  address_lookup_cache: 'address lookup cache',
  travel_matrix_cache: 'road-matrix cache',
  route_geometry_cache: 'route geometry cache',
  route_geometry_usage: 'geometry cache accounting',
  /* 0119 (maps-cost-1): what each travel-matrix call cost, by screen; no addresses. */
  travel_matrix_usage: 'road-matrix spend accounting',
  /* 0119 (maps-cost-1): the automatic repair's last answer per day, reused for ten minutes. */
  rolling_auto_answers: 'automatic repair throttle',
  /* 0117 order_split_parts and 0118 driver_time_reports were withheld here on maps-cost-1 and dumped on no-idle-1; the
     integrated head (live-dispatch-1) keeps them DUMPED (below), so a backup carries them. */
  write_keys: 'idempotency keys',
  order_cas: 'compare-and-set guard for order writes',
  plan_cas: 'compare-and-set guard for plan writes',
  plan_commits: 'plan commit guard',
  plan_artifacts: 'raw solver artifacts',
  planning_authority: 'internal planning lock',
  planning_authority_dates: 'internal planning lock',
  order_item_sync_flags: 'import bookkeeping',
  order_sources: 'raw import staging',
  review_source_rows: 'raw import staging',
  legacy_revenue_rows: 'raw import staging',
  review_polls: 'review polling bookkeeping',
  review_poll_days: 'review polling bookkeeping',
  review_thankyous: 'review thank-you bookkeeping',
  practice_owned_rows: 'practice-isolation bookkeeping',
  load_points: 'reference data, edited through its own screen',
  reload_point_choices: 'reload bookkeeping',
  order_distance_quotes: 'long-distance quote cache',
  amount_backfill_corrections: 'one-off historical correction log'
};

/* Allow-list, so an export can never be turned into arbitrary SQL. */
const ENTITIES = {
  /* REFERRED BY, in words, beside the id (owner, 10/8). */
  orders: 'SELECT o.*, (SELECT d.display_name FROM drivers d WHERE d.id = o.preferred_driver_id) AS referred_by_driver ' +
    'FROM orders o ORDER BY o.created_at',
  raw_order_sources: 'SELECT * FROM raw_order_sources ORDER BY imported_at',
  communication_events: 'SELECT * FROM communication_events ORDER BY occurred_at',
  /* 0100: every "move to a day" text, and what the customer answered (the Waiting box reads it). */
  new_day_proposals: 'SELECT * FROM new_day_proposals ORDER BY proposed_at',
  reorder_opportunities: 'SELECT * FROM reorder_opportunities ORDER BY created_at',
  /* delivery-fee-economics-1: every long-distance fee quote and what the customer said (the learning data). */
  delivery_fee_quotes: 'SELECT * FROM delivery_fee_quotes ORDER BY quoted_at',
  contact_consent_events: 'SELECT * FROM contact_consent_events ORDER BY occurred_at',
  /* LEGACY LINKAGE 1 (0083): last season's paid history as evidence. Exported with rows like
     orders (identities carry a name and a phone, as orders do), so an audit never reads a
     confident zero from a table the export did not know. */
  customer_identities: 'SELECT * FROM customer_identities ORDER BY created_at, id',
  purchase_evidence_links: 'SELECT * FROM purchase_evidence_links ORDER BY created_at, id',
  legacy_ledger_rows: 'SELECT * FROM legacy_ledger_rows ORDER BY created_at, id',
  routes: 'SELECT * FROM routes ORDER BY route_date',
  route_stops: 'SELECT * FROM route_stops ORDER BY route_id, stop_sequence',
  completion_events: 'SELECT * FROM completion_events ORDER BY server_received_at',
  payment_status: 'SELECT * FROM payment_status ORDER BY updated_at',
  /* 5.0H.72 — THE BACK OFFICE IS EXPORTABLE FROM THE DAY IT EXISTS.
     Every previous pass that added a table and forgot this one produced audits
     that reported a confident ZERO for data that was sitting in the database,
     because an entity the exporter has never heard of answers with an empty
     list rather than an error. These are registered in the same commit that
     creates them so that cannot happen again. */
  employee_work: 'SELECT * FROM employee_work ORDER BY work_date, created_at',
  employee_compensation: 'SELECT * FROM employee_compensation ORDER BY work_date, created_at',
  cash_custody: 'SELECT * FROM cash_custody ORDER BY created_at',
  /* OCP1: the event feed, exportable from the day it exists. */
  operator_events: 'SELECT * FROM operator_events ORDER BY occurred_at',
  /* DO1: every ask Bray sent a driver, and what came back. */
  driver_outreach: 'SELECT * FROM driver_outreach ORDER BY created_at',
  service_recovery: 'SELECT * FROM service_recovery ORDER BY created_at',
  /* 5.0H.79F — the owner's route-order decisions. Exported with its rows: a later
     evaluation has to know a slower route was a CHOICE, not a planner error, and
     the table holds order ids and reasons, no customer detail. Removed pins are
     kept (removed_at), so the export shows when Lyle changed his mind too. */
  route_order_pins: 'SELECT * FROM route_order_pins ORDER BY created_at',
  load_fit_decisions: 'SELECT * FROM load_fit_decisions ORDER BY created_at',
  supporting_documents: 'SELECT * FROM supporting_documents ORDER BY created_at',
  reconciliation_events: 'SELECT * FROM reconciliation_events ORDER BY created_at',
  exceptions: 'SELECT * FROM exceptions ORDER BY created_at',
  driver_availability: 'SELECT * FROM driver_availability ORDER BY delivery_date',
  plan_versions: 'SELECT * FROM plan_versions ORDER BY delivery_date, version',
  review_events: 'SELECT * FROM review_events ORDER BY imported_at',
  review_matches: 'SELECT * FROM review_matches ORDER BY created_at',
  driver_bonuses: 'SELECT * FROM driver_bonuses ORDER BY created_at',
  photo_assets: 'SELECT * FROM photo_assets ORDER BY uploaded_at',
  /* order-photos-1 (0114): the photos attached to an order for its driver. Metadata only (keys, captions, sizes, who
     added or removed it); the bytes stay in the private bucket. */
  order_photos: 'SELECT * FROM order_photos ORDER BY created_at',
  /* extra-work-hourly-1 (0116): an order's extra work by the hour, its rate, the minutes timed and the charge. */
  order_extra_work: 'SELECT * FROM order_extra_work ORDER BY created_at',
  /* no-idle-1 (0119): what each customer asked for and what HSF told them (append-only), and the drivers' early asks. */
  order_time_windows: 'SELECT * FROM order_time_windows ORDER BY created_at',
  early_arrival_asks: 'SELECT * FROM early_arrival_asks ORDER BY created_at',
  /* split-order-1 (0117) and on-time-1 (0118), registered here so no table is silently out of the export. */
  order_split_parts: 'SELECT * FROM order_split_parts ORDER BY created_at',
  driver_time_reports: 'SELECT * FROM driver_time_reports ORDER BY created_at',
  /* live-dispatch-1 (0121): every "Add to driver now" that was sent, with its warnings and the typed reason. */
  live_adds: 'SELECT * FROM live_adds ORDER BY created_at',
  /* day-recovery-1 (0124): a delivery held for a driver, a driver out mid-day, the drafted customer texts, a truck size
     a driver gave. */
  held_stops: 'SELECT * FROM held_stops ORDER BY held_at',
  driver_outs: 'SELECT * FROM driver_outs ORDER BY created_at',
  /* move-stop-1 (0129): each stop the office moved off one driver's sent route. */
  stop_moves: 'SELECT * FROM stop_moves ORDER BY created_at',
  /* split-pay-1 (0130): one row per way a delivery was paid, when it was paid two ways. */
  payment_parts: 'SELECT * FROM payment_parts ORDER BY created_at',
  recovery_texts: 'SELECT * FROM recovery_texts ORDER BY created_at',
  truck_capacity_statements: 'SELECT * FROM truck_capacity_statements ORDER BY created_at',
  standards_revisions: 'SELECT * FROM standards_revisions ORDER BY rev',
  drivers: 'SELECT id, display_name, active, training_status, driver_tier, created_at, updated_at FROM drivers ORDER BY created_at',
  trucks: 'SELECT * FROM trucks ORDER BY created_at',
  audit_log: 'SELECT * FROM audit_log ORDER BY created_at',
  /* 5.0D: training history has to be readable, or "we keep a history" is a
     claim rather than a fact. Same for post-approval changes and the driver
     progress checkpoints. */
  training_events: 'SELECT * FROM training_events ORDER BY created_at',
  order_changes: 'SELECT * FROM order_changes ORDER BY created_at',
  /* 5.0H.61 — `checkpoint_json` is now exported.
     It was omitted, and that omission is why the first attempt to work out what
     happened on 5 September could say only "24 checkpoints, all type STEP". The
     payload is where `step` lives, and `step` is the answer to "how far into the
     delivery did the driver actually get" — the single most useful question
     anybody has asked of this table.
     There is no new exposure: the payload is the driver's own work state, it is
     built from a server-side allow-list in `api/driver/checkpoint.js`, and this
     endpoint already requires an operator. Withholding it protected nothing and
     cost the one investigation it existed for. */
  driver_progress_checkpoints:
    'SELECT id, route_id, route_stop_id, driver_id, route_version, checkpoint_type, ' +
    'checkpoint_json, client_updated_at, server_received_at, sequence, completed ' +
    'FROM driver_progress_checkpoints ORDER BY server_received_at',

  /* 5.0H.37 — evidence that existed only in the database until now.
     The owner's stated test of this app is whether every useful business fact
     can be got back out without database archaeology, and these were all
     failing it: what a day actually cost, when trucks left the barn and came
     back, what has been spent, and now the whole capacity story — the model
     that produced a first estimate, the loads that proved a truck holds more,
     and the line between setting the app up and using it. */
  plan_actuals: 'SELECT * FROM plan_actuals ORDER BY delivery_date',
  route_load_events: 'SELECT * FROM route_load_events ORDER BY created_at',
  route_departures: 'SELECT * FROM route_departures ORDER BY created_at',
  expenses: 'SELECT * FROM expenses ORDER BY occurred_at',
  capacity_model: 'SELECT * FROM capacity_model ORDER BY rev',
  capacity_observations: 'SELECT * FROM capacity_observations ORDER BY observed_at',
  /* P2R (0072) — today's truck truth, driver proposals, repair decisions, and
     the stops a repair removed. */
  truck_day_capacity: 'SELECT * FROM truck_day_capacity ORDER BY delivery_date, recorded_at',
  order_correction_proposals: 'SELECT * FROM order_correction_proposals ORDER BY created_at',
  repair_attempts: 'SELECT * FROM repair_attempts ORDER BY started_at',
  route_stop_tombstones: 'SELECT * FROM route_stop_tombstones ORDER BY removed_at',
  go_live_cutover: 'SELECT * FROM go_live_cutover ORDER BY cutover_at',

  /* 5.0H.40 — the learning layer, in full. The judgement AND what it was
     judged from, so somebody in Excel or a notebook can re-derive every
     recommendation rather than taking one on trust. */
  learning_observations: 'SELECT * FROM learning_observations ORDER BY delivery_date DESC, created_at DESC',
  standards_recommendations: 'SELECT * FROM standards_recommendations ORDER BY created_at DESC',
  past_deliveries: 'SELECT * FROM past_deliveries ORDER BY delivered_on DESC',

  /* 5.0H.66 and 5.0H.67 — added here because they were NOT, and their absence
     was silent. A read for an unknown entity is refused with BAD_REQUEST, and a
     caller that treats the empty result as "no rows" gets a check that always
     passes: the 5.0H.66 post-deploy verification asked whether Conrad had a
     day-close row and got "0" from an endpoint that had never heard of the
     table. The answer happened to be right and the question was never asked. */
  route_day_close: 'SELECT * FROM route_day_close ORDER BY closed_at DESC',
  /* timekeeping-1 (0090): barn arrivals and barn returns, as their own facts. Times and ids only. */
  shift_events: 'SELECT * FROM shift_events ORDER BY COALESCE(occurred_at, recorded_at) DESC',

  /* 5.0H.70 — TABLES THAT AN AUDIT KEPT ASKING FOR AND SILENTLY GETTING
     NOTHING BACK. An unknown entity is refused with BAD_REQUEST, and a caller
     that treats the empty result as "no rows" gets an answer that is always
     "zero" and always wrong. Three separate read-only audits in this project
     reported a count of 0 for a table the export had never heard of. */
  device_readiness: 'SELECT * FROM device_readiness ORDER BY created_at DESC',
  order_items: 'SELECT * FROM order_items ORDER BY order_id',
  late_closeouts: 'SELECT * FROM late_closeouts ORDER BY created_at DESC',
  equipment_custody: 'SELECT * FROM equipment_custody ORDER BY created_at DESC',
  operator_obligations: 'SELECT * FROM operator_obligations ORDER BY created_at DESC',
  route_downloads: 'SELECT * FROM route_downloads ORDER BY downloaded_at DESC',
  route_version_accepted: 'SELECT * FROM route_version_accepted ORDER BY recorded_at DESC',
  practice_sessions: 'SELECT * FROM practice_sessions ORDER BY started_at DESC',
  truck_switches: 'SELECT * FROM truck_switches ORDER BY created_at DESC',
  driver_day_truck: 'SELECT * FROM driver_day_truck ORDER BY delivery_date DESC',
  defer_decisions: 'SELECT * FROM defer_decisions ORDER BY created_at DESC',
  operator_settings: 'SELECT * FROM operator_settings ORDER BY key',
  revenue_entries: 'SELECT * FROM revenue_entries ORDER BY created_at DESC',
  /* 0127 (rev365-1): the owner's Revenue Track rows, every version, kept as history for the 365-day figure. */
  revenue_history_rows: 'SELECT * FROM revenue_history_rows ORDER BY source_key, version',
  driver_readiness: 'SELECT * FROM driver_readiness ORDER BY delivery_date DESC',
  readiness_events: 'SELECT * FROM readiness_events ORDER BY created_at DESC',
  route_stop_amendments: 'SELECT * FROM route_stop_amendments ORDER BY created_at DESC',
  plan_revisions: 'SELECT * FROM plan_revisions ORDER BY updated_at DESC',
  driver_working_confirmations:
    'SELECT * FROM driver_working_confirmations ORDER BY confirmed_at DESC',
  notification_sends: 'SELECT * FROM notification_sends ORDER BY created_at DESC',
  /* 0105: the drivers' own alerts (his day, his barn time; never a customer). claimed_json names subscription ids only. */
  driver_notifications: 'SELECT * FROM driver_notifications ORDER BY created_at DESC',
  customer_message_snapshots:
    'SELECT * FROM customer_message_snapshots ORDER BY sent_at DESC',
  /* 0089 (customer-messaging-1): the owner's edits to a customer draft, with the draft version
     each was written against. Customer words, exported like communication_events.body_text. */
  customer_message_edits: 'SELECT * FROM customer_message_edits ORDER BY edited_at DESC',
  /* 5.0H.82 — money truth must be reconstructable from an export: the history
     of every change to a verified money fact, and whether each real business
     event reached the human-readable tracker. */
  economic_corrections: 'SELECT * FROM economic_corrections ORDER BY created_at DESC',
  external_sync_state: 'SELECT * FROM external_sync_state ORDER BY updated_at DESC',
  /* data-repair-1 (0092): the owner's repairs, each a row with who, when, why. A repair that cannot be read
     back from an export is one nobody can audit. */
  tip_corrections: 'SELECT * FROM tip_corrections ORDER BY created_at DESC',
  day_association_overrides: 'SELECT * FROM day_association_overrides ORDER BY created_at DESC',
  employee_compensation_payments: 'SELECT * FROM employee_compensation_payments ORDER BY created_at DESC',
  /* operator-release-b-2 (0094, 0097): business data, exported with rows so a backup or an audit never reads a confident
     zero. day_packets holds the drafted and SENT driver group text (it is what pay start is read from); the equipment
     rows say who used HSF's wheelbarrow or strap; driver_referral_bonuses is the once-per-order referral ledger. */
  day_packets: 'SELECT * FROM day_packets ORDER BY delivery_date, generated_at, id',
  day_packet_equipment: 'SELECT * FROM day_packet_equipment ORDER BY delivery_date, driver_id',
  driver_referral_bonuses: 'SELECT * FROM driver_referral_bonuses ORDER BY created_at, id',
  /* operator-release-b-3 (0099): the day close-out. Who handed Lyle what cash, the official end and told start Bray set, and
     the day's closed-out expense line; a backup that lacked them would read a confident zero for a paid day. */
  driver_cash_handovers: 'SELECT * FROM driver_cash_handovers ORDER BY delivery_date, created_at, id',
  day_closeout_drivers: 'SELECT * FROM day_closeout_drivers ORDER BY delivery_date, driver_id',
  day_closeouts: 'SELECT * FROM day_closeouts ORDER BY delivery_date',
  /* books-rhythm-1 (0108): CLOSE THE BOOKS. The notes on a revenue row and a pay text, a settlement agreed after delivery
     (the original charge, what was received, the refund and why), and "I sent the money" per driver per close. Money
     history: a backup or an audit that lacked them would read a confident zero for a closed, paid range. */
  books_order_notes: 'SELECT * FROM books_order_notes ORDER BY updated_at, order_id',
  books_pay_notes: 'SELECT * FROM books_pay_notes ORDER BY to_date, driver_id',
  revenue_settlements: 'SELECT * FROM revenue_settlements ORDER BY created_at, id',
  books_payouts: 'SELECT * FROM books_payouts ORDER BY to_date, created_at, id',
  /* schedule-calendar-1 (0107): the last plan offered for a day, kept for the SCHEDULE calendar after the plan artifact is
     pruned. A picture of an offer, never an input to approval or planning; exported so "what was offered" can be read. */
  calendar_plan_snapshots: 'SELECT * FROM calendar_plan_snapshots ORDER BY delivery_date, data_mode',
  /* quo-send-1 (0113): every Quo send attempt (the write key, its Quo id, what Quo said about delivery), and each webhook
     delivery id answered. Customer words, exported like communication_events.body_text; no key or secret is stored. */
  quo_sends: 'SELECT * FROM quo_sends ORDER BY created_at, part_index',
  quo_webhook_events: 'SELECT * FROM quo_webhook_events ORDER BY received_at'
};

function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const entity = url.searchParams.get('entity') || 'ALL';
  const format = (url.searchParams.get('format') || 'json').toLowerCase();

  if (entity === 'ALL') {
    return ok({
      available_entities: Object.keys(ENTITIES),
      count_only_entities: Object.keys(COUNT_ONLY),
      usage: '/api/operator/export?entity=completion_events&format=csv',
      counts: '/api/operator/export?entity=COUNTS  — row counts for everything, rows for nothing',
      note: 'Append-only tables export verbatim. Estimated/derived values are labelled in the row itself (e.g. trucks.capacity_source, plan_versions.engine); everything else is observed.'
    });
  }

  /* HOW MANY, WITHOUT WHAT (5.0H.70).
   *
   * Some tables hold credentials — device tokens, pairing nonces, push endpoints
   * — and must never be dumped. But "is anything in there" is a completely
   * ordinary question for a read-only audit, and refusing it is what made three
   * separate audits in this project report a confident, meaningless zero.
   *
   * So counts are answerable for everything and rows for only what is safe. */
  if (entity === 'COUNTS') {
    const counts = {};
    const failed = [];
    for (const name of Object.keys(ENTITIES).concat(Object.keys(COUNT_ONLY))) {
      try {
        const row = await db.prepare('SELECT COUNT(*) AS n FROM ' + name).first();
        counts[name] = Number((row && row.n) || 0);
      } catch (e) {
        /* A table that cannot be counted is reported as unreadable, never as
           empty. That distinction is the entire point of this branch. */
        failed.push(name);
      }
    }
    return ok({ entity: 'COUNTS', counts, unreadable: failed,
      note: 'Row counts only. Tables holding credentials are counted here and ' +
            'never exported as rows.' });
  }

  const sql = ENTITIES[entity];
  if (!sql) return badRequest('Unknown entity. Call ?entity=ALL for the list.');

  const { results = [] } = await db.prepare(sql).all();

  if (format === 'csv') {
    return new Response(toCsv(results), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="hsf-' + entity + '.csv"',
        'Cache-Control': 'no-store'
      }
    });
  }
  return ok({ entity, count: results.length, rows: results });
});
