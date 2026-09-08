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

/* Allow-list, so an export can never be turned into arbitrary SQL. */
const ENTITIES = {
  orders: 'SELECT * FROM orders ORDER BY created_at',
  raw_order_sources: 'SELECT * FROM raw_order_sources ORDER BY imported_at',
  communication_events: 'SELECT * FROM communication_events ORDER BY occurred_at',
  routes: 'SELECT * FROM routes ORDER BY route_date',
  route_stops: 'SELECT * FROM route_stops ORDER BY route_id, stop_sequence',
  completion_events: 'SELECT * FROM completion_events ORDER BY server_received_at',
  payment_status: 'SELECT * FROM payment_status ORDER BY updated_at',
  reconciliation_events: 'SELECT * FROM reconciliation_events ORDER BY created_at',
  exceptions: 'SELECT * FROM exceptions ORDER BY created_at',
  driver_availability: 'SELECT * FROM driver_availability ORDER BY delivery_date',
  plan_versions: 'SELECT * FROM plan_versions ORDER BY delivery_date, version',
  review_events: 'SELECT * FROM review_events ORDER BY imported_at',
  review_matches: 'SELECT * FROM review_matches ORDER BY created_at',
  driver_bonuses: 'SELECT * FROM driver_bonuses ORDER BY created_at',
  photo_assets: 'SELECT * FROM photo_assets ORDER BY uploaded_at',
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
  notification_sends: 'SELECT * FROM notification_sends ORDER BY created_at DESC',
  customer_message_snapshots:
    'SELECT * FROM customer_message_snapshots ORDER BY sent_at DESC'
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
      usage: '/api/operator/export?entity=completion_events&format=csv',
      note: 'Append-only tables export verbatim. Estimated/derived values are labelled in the row itself (e.g. trucks.capacity_source, plan_versions.engine); everything else is observed.'
    });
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
