/* /api/operator/mirror-export — a flat, readable snapshot for the Google Sheet
   backup mirror.

   Read-only and deliberately boring: active orders, completed orders, revenue,
   and a sync-status line, each as rows a spreadsheet can paste straight in.

   This is a BACKUP VIEW, not a second source of truth. Nothing reads it back.
   If the mirror stops refreshing, the sheet keeps its last copy and says how old
   it is — which is the useful failure, not a blank tab.

   Auth: the operator token, or the same bridge secret the intake script uses,
   so the mirror script does not need a second credential. */

import { handler, ok, requireDb } from '../../_lib/http.mjs';
import { operatorAuth } from '../../_lib/auth.mjs';
import { sha256Hex } from '../../_lib/auth.mjs';
import { dollarStringFromCents } from '../../_lib/db.mjs';
import { REAL_MONEY_SQL } from '../../_lib/revenue.mjs';
import { businessDayOf } from '../../_lib/business-date.mjs';

async function allowed(context, db) {
  /* The Apps Script mirror sends the bridge secret. It is checked first, so the mirror's own calls are not
     counted as wrong owner secrets; anything else goes through operatorAuth, which counts and limits. */
  const expected = context.env && context.env.HSF_BRIDGE_SECRET;
  const header = (context.request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (expected && header) {
    const [a, b] = await Promise.all([sha256Hex(header), sha256Hex(expected)]);
    if (a === b) return true;
  }
  const who = await operatorAuth(context, db);
  return !who.error;
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  if (!(await allowed(context, db))) {
    return new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED' } }), {
      status: 401, headers: { 'Content-Type': 'application/json' }
    });
  }

  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.phone, o.address, o.package, o.service,
            o.order_status, o.requested_date, o.planned_date, o.time_window,
            o.amount_due_cents, o.amount_override_cents, o.notes, o.created_at,
            (SELECT r.route_date FROM route_stops s JOIN routes r ON r.id = s.route_id
              WHERE s.order_id = o.id LIMIT 1) AS route_date,
            (SELECT d.display_name FROM route_stops s JOIN routes r ON r.id = s.route_id
               JOIN drivers d ON d.id = r.driver_id WHERE s.order_id = o.id LIMIT 1) AS driver_name,
            /* THE BACKUP MUST BACK UP WHAT WAS ACTUALLY CHARGED.
               The order's own amount is what was ordered; if a driver found a
               different load at the driveway and corrected it, the finalized
               amount on the stop is the figure the customer was billed. A sheet
               that mirrored the pre-correction number would be a second story
               about the same delivery, printed monthly, in the one place used to
               check the app. */
            (SELECT s.finalized_amount_cents FROM route_stops s
              WHERE s.order_id = o.id AND s.finalized_amount_cents IS NOT NULL
              ORDER BY s.finalized_at DESC LIMIT 1) AS finalized_amount_cents
       FROM orders o
      WHERE COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
      ORDER BY o.created_at DESC`
  ).all();

  const isDone = (o) => ['COMPLETED', 'CANCELED'].indexOf(String(o.order_status || '').toUpperCase()) !== -1;
  const orderRow = (o) => [
    o.customer_name || '', o.order_status || '', o.package || '', o.service || '',
    o.planned_date || o.route_date || o.requested_date || '', o.driver_name || '',
    o.address || '', o.phone || '',
    o.finalized_amount_cents !== null && o.finalized_amount_cents !== undefined
      ? dollarStringFromCents(o.finalized_amount_cents)
      : (o.amount_override_cents !== null && o.amount_override_cents !== undefined
          ? dollarStringFromCents(o.amount_override_cents)
          : (o.amount_due_cents !== null && o.amount_due_cents !== undefined
              ? dollarStringFromCents(o.amount_due_cents) : '')),
    (o.notes || '').replace(/\s+/g, ' ').slice(0, 200)
  ];

  const { results: revenue = [] } = await db.prepare(
    `SELECT occurred_date, customer_name, description, source_type, status,
            payment_method, amount_cents, received_cents, difference_class
       FROM revenue_entries WHERE ${REAL_MONEY_SQL}
      ORDER BY occurred_date DESC LIMIT 1000`
  ).all();

  /* A BACKUP THAT IS QUIETLY PARTIAL IS NOT A BACKUP.

     This is the copy that survives the app being wrong, and it caps revenue at
     1,000 rows and reviews at 500 while presenting itself as the whole picture.
     Nothing reads it back, so the day the cap is crossed nobody finds out — the
     sheet just stops gaining the oldest history. The caps stay (the mirror runs
     on a schedule and must not become an unbounded read), but the sheet is told
     what it is holding, in its own SYNC tab, in words. */
  const revenueTotal = await (async () => {
    try {
      const r = await db.prepare(
        `SELECT COUNT(*) AS n FROM revenue_entries WHERE ${REAL_MONEY_SQL}`).first();
      return r ? Number(r.n) : null;
    } catch { return null; }
  })();

  /* Reviews are relationship history, not operational truth — but a backup of
     who reviewed and who was thanked is exactly the sort of thing worth having
     outside the app. */
  let reviews = [];
  try {
    const res = await db.prepare(
      `SELECT re.reviewer_name, re.rating, re.review_date, re.related_customer,
              m.confidence, o.customer_name, d.display_name AS driver_name,
              (SELECT t.sent_at FROM review_thankyous t WHERE t.review_event_id = re.id) AS thanked_at
         FROM review_events re
         LEFT JOIN review_matches m ON m.review_event_id = re.id
         LEFT JOIN orders o ON o.id = m.order_id
         LEFT JOIN drivers d ON d.id = m.driver_id
        ORDER BY re.imported_at DESC LIMIT 500`
    ).all();
    reviews = res.results || [];
  } catch (e) {
    /* An older database without the review tables still gets every other tab. */
    reviews = [];
  }

  const { results: sources = [] } = await db.prepare(
    `SELECT id, label, last_poll_at, last_success_at, last_row_seen, rows_imported, last_error
       FROM order_sources ORDER BY id`
  ).all();

  const generatedAt = new Date().toISOString();

  return ok({
    generated_at: generatedAt,
    tabs: {
      ACTIVE_ORDERS: {
        headers: ['Customer', 'Status', 'Package', 'Service', 'Date', 'Driver',
                  'Address', 'Phone', 'Amount', 'Notes'],
        rows: orders.filter((o) => !isDone(o)).map(orderRow)
      },
      COMPLETED_ORDERS: {
        headers: ['Customer', 'Status', 'Package', 'Service', 'Date', 'Driver',
                  'Address', 'Phone', 'Amount', 'Notes'],
        rows: orders.filter(isDone).map(orderRow)
      },
      MONEY: {
        headers: ['Date', 'Customer', 'Description', 'Source', 'Status', 'Method',
                  'Amount', 'Received', 'Unclassified difference'],
        rows: revenue.map((r) => [
          r.occurred_date || '', r.customer_name || '', r.description || '',
          String(r.source_type || '').replace(/_/g, ' '), r.status || '',
          r.payment_method || '', dollarStringFromCents(r.amount_cents || 0),
          dollarStringFromCents(r.received_cents || 0),
          r.difference_class === 'UNCLASSIFIED' ? 'YES — not counted' : ''
        ])
      },
      REVIEWS: {
        headers: ['Reviewer', 'Matched customer', 'Review date', 'Rating',
                  'Thank-you', 'Driver credited', 'Match confidence'],
        rows: reviews.map((r) => [
          r.reviewer_name || '', r.customer_name || r.related_customer || '',
          r.review_date || '', r.rating === null || r.rating === undefined ? '' : String(r.rating),
          r.thanked_at ? 'sent ' + businessDayOf(r.thanked_at) : 'not yet',
          r.driver_name || '', r.confidence || ''
        ])
      },
      SYNC_STATUS: {
        headers: ['Source', 'Last heard from', 'Last success', 'Last row', 'Rows imported', 'Last error'],
        rows: sources.map((s) => [
          s.label || s.id, s.last_poll_at || 'never', s.last_success_at || 'never',
          s.last_row_seen === null || s.last_row_seen === undefined ? '' : String(s.last_row_seen),
          String(s.rows_imported || 0), s.last_error || ''
        ]).concat([
          /* Stated in the sheet itself, not only in the JSON, because the sheet
             is what somebody opens when the app is unavailable. */
          ['MONEY tab', '', '', '',
            String(revenue.length) +
              (revenueTotal !== null && revenueTotal > revenue.length
                ? ' of ' + revenueTotal : ''),
            revenueTotal !== null && revenueTotal > revenue.length
              ? 'PARTIAL — the newest ' + revenue.length + ' of ' + revenueTotal +
                ' money rows. Older history is NOT in this backup.'
              : 'Complete.'],
          ['REVIEWS tab', '', '', '', String(reviews.length),
            reviews.length >= 500
              ? 'PARTIAL — capped at the newest 500 reviews.'
              : 'Complete.']
        ])
      }
    },
    coverage: {
      money_rows: revenue.length,
      money_rows_total: revenueTotal,
      money_complete: revenueTotal === null ? null : revenueTotal <= revenue.length,
      review_rows: reviews.length,
      review_rows_capped: reviews.length >= 500
    },
    note: 'A readable backup of the operational data. HSF remains the operational ' +
      'truth; this mirror is never read back and never edits the source sheets.' +
      (revenueTotal !== null && revenueTotal > revenue.length
        ? ' THIS EXPORT IS PARTIAL: it carries the newest ' + revenue.length +
          ' of ' + revenueTotal + ' money rows.'
        : '')
  });
});
