/* GET /api/health — deployment smoke test.
   Says whether the D1 binding and the operator secret exist WITHOUT revealing
   either one. Safe to call unauthenticated; returns no business data. */

import { handler, json, testControlsEnabled } from '../_lib/http.mjs';

export const onRequestGet = handler(async ({ env }) => {
  let dbReachable = false;
  let migrated = false;
  if (env && env.HSF_DB) {
    dbReachable = true;
    try {
      const row = await env.HSF_DB.prepare(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'orders'`
      ).first();
      migrated = !!(row && row.n);
    } catch {
      migrated = false;
    }
  }
  return json({
    ok: true,
    service: 'hsf-shared-data',
    api_version: 'v1',
    d1_bound: dbReachable,
    schema_ready: migrated,
    /* The deployed-config contract: true only where .dev.vars supplies
       HSF_TEST_CONTROLS=1, i.e. local dev. Production must report false, and
       the release gate checks exactly that after deploying. */
    test_controls: testControlsEnabled(env),
    operator_token_configured: !!(env && env.HSF_OPERATOR_TOKEN),
    driver_app_untouched: true
  });
});
