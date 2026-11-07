/* GET /api/operator/system-status — is the machinery actually working?
 *
 * This exists because of a specific, avoidable mistake.
 *
 * A set of Operator screenshots was taken on a local machine and reviewed by a
 * human. They showed "CURRENT WEBSITE orders are NOT reaching this app" and
 * "10 addresses have never been checked on a map — no road data". Both looked
 * like production emergencies. Both were artefacts of the local environment: a
 * test database has never had the Apps Script bridge poll it, and a laptop has
 * no Maps secret. Production had polled both sheets minutes earlier and had a
 * working Maps key.
 *
 * Nothing was wrong. But there was no single place to ask "what does production
 * actually think is true right now", so the only way to find out was to
 * reverse-engineer it from four tables and a secrets list — which is exactly
 * what happened, and it cost a working session.
 *
 * So: one read-only endpoint that answers it. No provider is called, nothing is
 * written, and no secret value is ever returned — only whether one is present.
 * The production visual smoke compares what a screen SAYS against what this
 * REPORTS, which is the check that would have caught the confusion immediately.
 */

import { geometryUsage } from '../../_lib/route-geometry.mjs';
import { handler, ok, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { mapsMode, matrixUsage } from '../../_lib/geo-adapter.mjs';
import { trialStatus, MAINTENANCE } from '../../_lib/maintenance.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { orderSourceHealth } from '../../_lib/order-sync-health.mjs';

/* How stale the REVIEW sheet's poll has to be before it is worth saying so. The
   bridge runs on a schedule; a gap of most of a day means it has stopped.

   An ORDER feed is no longer judged by this (order-sync-30min, 2026-10-17): it is
   STALE exactly when TODAY's ORDER SYNC IS OFF card and Bray's alert say intake
   has stopped — half an hour of silence while HSF is open, three hours at night
   (order-sync-health.mjs). A diagnostics page that said HEALTHY for a day after
   the alert had gone out would be the confusion this endpoint exists to end. */
const INTAKE_STALE_HOURS = 26;

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);

  /* ---- intake ---------------------------------------------------------- */
  const { results: sources = [] } = await db.prepare(
    `SELECT id, label, active, last_poll_at, last_success_at, last_error, last_error_at,
            rows_imported, last_row_seen
       FROM order_sources ORDER BY id`
  ).all();

  const now = Date.now();
  const intake = sources.map((s) => {
    const at = s.last_success_at ? Date.parse(s.last_success_at) : null;
    const hours = at ? (now - at) / 3600000 : null;
    return {
      id: s.id,
      label: s.label,
      active: !!s.active,
      last_success_at: s.last_success_at || null,
      hours_since_success: hours === null ? null : Math.round(hours * 10) / 10,
      rows_imported: Number(s.rows_imported || 0),
      last_error: s.last_error || null,
      /* NEVER_RUN is a genuinely different state from STALE, and conflating
         them is what made a fresh test database look like a production
         outage. A database that has never been polled has no history to be
         stale against. */
      health: !s.active ? 'INACTIVE'
        : at === null ? 'NEVER_RUN'
        : (s.id === 'REVIEW_SOURCE' ? hours > INTAKE_STALE_HOURS
                                    : orderSourceHealth(s, now).state === 'QUIET') ? 'STALE'
        : s.last_error ? 'ERRORING'
        : 'HEALTHY'
    };
  });

  /* ---- road data ------------------------------------------------------- */
  /* mapsMode() reads configuration only — no network, no spend, and it never
     returns the key itself. */
  const gate = mapsMode(context.env);
  const cached = (await db.prepare(
    `SELECT COUNT(*) AS legs, MAX(created_at) AS newest FROM travel_matrix_cache`
  ).first()) || {};

  const home = (await db.prepare(
    `SELECT street, city, latitude, longitude, geocode_status
       FROM load_points WHERE is_home_base = 1 AND active = 1 LIMIT 1`
  ).first()) || null;

  /* ---- the day the Operator is about to plan --------------------------- */
  const today = businessToday();
  const openOrders = (await db.prepare(
    `SELECT COUNT(*) AS n FROM orders
      WHERE order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND archived_at IS NULL AND pre_cutover = 0
        AND COALESCE(data_mode,'PRODUCTION') = 'PRODUCTION'`
  ).first()) || {};

  const std = (await db.prepare(
    `SELECT rev FROM standards_revisions WHERE active = 1 LIMIT 1`
  ).first()) || {};

  /* ---- the picture, the backup, the dot, the code ----------------------- */
  /* Each of these answers one line of the owner's System health screen. None of
     them calls a provider: presence of configuration, and facts already in the
     database. Whether a KEY EXISTS is reported; the key itself never is. */

  /* THE MAP. A separate, referrer-restricted browser credential — deliberately
     not the server key, which must never reach a page. */
  const mapKey = !!(context.env && context.env.HSF_MAPS_BROWSER_KEY);

  /* DRIVER LOCATION. What the drivers' phones have actually been providing,
     rather than what the app is capable of. Thirty days is enough to describe
     the current season without turning this into an analytics query. */
  const since = new Date(now - 30 * 86400000).toISOString();
  const prov = (await db.prepare(
    `SELECT
        SUM(CASE WHEN provider = 'NATIVE_BACKGROUND' THEN 1 ELSE 0 END) AS native,
        SUM(CASE WHEN provider = 'WEB_FOREGROUND'    THEN 1 ELSE 0 END) AS web,
        SUM(CASE WHEN ended_at IS NULL               THEN 1 ELSE 0 END) AS open_now,
        COUNT(*) AS total
       FROM driver_tracking_sessions WHERE started_at >= ?`
  ).bind(since).first().catch(() => null)) || {};

  /* DATA BACKUP. Cloudflare's Time Travel is continuous and needs nothing from
     anybody, so the only variable is whether a copy has been taken that would
     outlive the account. `last_export_at` is a setting the export writes. */
  const lastExport = (await db.prepare(
    `SELECT updated_at FROM operator_settings WHERE key = 'last_export_at'`
  ).first().catch(() => null)) || {};

  return ok({
    as_of: new Date().toISOString(),

    /* THE FLAG THAT EXPLAINS EVERYTHING ELSE. A screenshot taken against an
       environment where this is true is a picture of a test rig, not of HSF. */
    is_test_environment: testControlsEnabled(context.env),

    intake: {
      sources: intake,
      /* One word, so a screen or a smoke test does not have to interpret the
         list. NEVER_RUN on a real deployment means the bridge was never switched
         on; on a local database it means nothing at all. */
      overall: intake.some((s) => s.health === 'ERRORING') ? 'ERRORING'
        : intake.some((s) => s.health === 'STALE') ? 'STALE'
        : intake.every((s) => s.health === 'NEVER_RUN') ? 'NEVER_RUN'
        : 'HEALTHY'
    },

    road: {
      /* LIVE means a key is present and the flag is on. It does not promise the
         provider answered — only that HSF is configured to ask. */
      mode: gate.mode,
      reason: gate.reason,
      cached_legs: Number(cached.legs || 0),
      newest_cached_at: cached.newest || null,
      home_base_on_file: !!home,
      home_base_geocoded: !!(home && typeof home.latitude === 'number'),
      /* Whether a plan made right now would be road-aware. The provider
         geocodes on demand, so an un-geocoded barn is a slower first plan
         rather than an estimated one — but it is worth saying, because it is
         the difference between a fast plan and a first-time-of-day pause. */
      expect_road_aware: gate.mode === 'LIVE' && !!home
    },

    /* THE PICTURE. Missing means the map does not draw; it means nothing else. */
    map: {
      browser_key_present: mapKey,
      health: mapKey ? 'HEALTHY' : 'UNAVAILABLE'
    },

    /* THE COPY THAT OUTLIVES THE SEASON. */
    backup: {
      automatic: true,
      automatic_window_days: 30,
      last_export_at: lastExport.updated_at || null,
      health: 'HEALTHY'
    },

    /* WHAT THE PHONES ARE ACTUALLY DOING. `APP_OPEN_ONLY` is today's normal and
       is not a fault: the native shell is documented, not built. */
    location: {
      sessions_30d: Number(prov.total || 0),
      native_sessions_30d: Number(prov.native || 0),
      web_sessions_30d: Number(prov.web || 0),
      open_sessions: Number(prov.open_now || 0),
      health: Number(prov.native || 0) > 0 ? 'BACKGROUND'
        : Number(prov.total || 0) > 0 ? 'APP_OPEN_ONLY'
        : 'IDLE'
    },

    /* THE ONE CALENDAR ITEM, AND THE WHOLE MAINTENANCE LIST (Parts 26–27). */
    calendar: trialStatus(new Date(now)),
    maintenance: MAINTENANCE,

    day: {
      today,
      open_orders: Number(openOrders.n || 0),
      standards_revision: std.rev === undefined ? null : Number(std.rev)
    },
    /* What the map's road routes have cost this month, measured (Part 11). */
    geometry: await (async () => {
      const m = new Date(); m.setUTCDate(1); m.setUTCHours(0, 0, 0, 0);
      try { return await geometryUsage(db, m.toISOString()); } catch { return null; }
    })(),
    /* What the travel matrix has cost this month, measured, by screen, against its ceiling (maps-cost-1). */
    matrix: await (async () => {
      const m = new Date(); m.setUTCDate(1); m.setUTCHours(0, 0, 0, 0);
      try { return await matrixUsage(db, m.toISOString(), context.env); } catch { return null; }
    })(),
  });
});
