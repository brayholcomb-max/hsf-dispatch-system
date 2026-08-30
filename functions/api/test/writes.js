/* GET /api/test/writes — the write-cost meter, TEST CONTROLS ONLY.

   Returns and (with ?reset=1) clears the accumulated D1 meta counters so the
   measurement script can read the true rows_written of one operation at a
   time. In production HSF_TEST_CONTROLS is absent and this endpoint answers
   404 — it does not exist as a capability there. */

import { handler, ok, testControlsEnabled, writeMeter, meterReset } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';

export const onRequestGet = handler(async (context) => {
  if (!testControlsEnabled(context.env)) {
    return new Response('Not found', { status: 404 });
  }
  const { denied } = await requireOperator(context); if (denied) return denied;
  const snapshot = { ...writeMeter };
  if (new URL(context.request.url).searchParams.get('reset') === '1') meterReset();
  return ok(snapshot);
});
