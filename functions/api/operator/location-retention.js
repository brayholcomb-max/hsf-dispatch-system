/* RAW LOCATION RETENTION, THE DRY RUN AND THE STATE OF IT: /api/operator/location-retention (location-retention-summarize-1).
 *
 *   GET ?days=90     what the retention job would summarize and delete today for that period, and nothing else.
 *
 * READ-ONLY BY CONSTRUCTION, not by care: the job runs against a database wrapper that throws on any statement that is
 * not a SELECT (location-retention.mjs readOnly), so this GET cannot summarize, delete, close a session or write an
 * audit row, whatever the data looks like. It exists so the owner can see the counts BEFORE choosing the period.
 *
 * `days` is the period to test (7 to 3650, default the owner's setting, else 90). Counts only: no position, name or
 * address is in the answer. Operator only. */
import { handler, ok, badRequest } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dryRunLocationRetention, MIN_DAYS } from '../../_lib/location-retention.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const asked = new URL(context.request.url).searchParams.get('days');
  let days = null;
  if (asked !== null && asked !== '') {
    days = Number(asked);
    if (!Number.isInteger(days) || days < MIN_DAYS || days > 3650) {
      return badRequest('days must be a whole number from ' + MIN_DAYS + ' to 3650');
    }
  }
  const dry = await dryRunLocationRetention(db, { days });
  return ok({ dry_run: true, ...dry });
});
