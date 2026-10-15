/* RAW LOCATION RETENTION: SUMMARIZE FIRST, THEN DELETE (location-retention-summarize-1).
 *
 * THE OWNER'S DECISION (2026-10-07, restated 2026-10-15): raw positions are kept 90 days and then deleted, and "it
 * should take the stats needed and then delete once we get everything we need". The App Store privacy text promises the
 * deletion. The business promise is that HSF keeps learning from what really happened. This file keeps both.
 *
 * WHAT A RAW POSITION IS ALLOWED TO LEAVE BEHIND  (location-facts.mjs)
 *   One row per driver per day in driver_location_day_summary: the totals the app already shows plus the barn leave and
 *   return, per-stop arrive/leave/dwell, per-leg minutes and metres, a p95 speed, and the source counts. No coordinates.
 *
 * A RAW POSITION IS DELETED ONLY WHEN
 *   1. the owner chose a period (location.raw_retention_days, a whole number of days, 7 or more)
 *   2. its business day is older than that period
 *   3. no hold covers that driver and day (settings group location_holds)
 *   4. its day's summary row says facts_complete_at, built from every row the day had, and the row being deleted was
 *      written before that moment. This is enforced in the DELETE statement itself, not only here, so a mistake in this
 *      file cannot delete a position whose day has no summary.
 *
 * A DAY THAT CANNOT BE SUMMARIZED IS KEPT AND FLAGGED, never deleted: retention_flag = SUMMARY_FAILED (the build threw),
 * or LATE_ROWS (rows turned up after deletion had begun, so the day can no longer be rebuilt). Both show in the audit
 * row's counts and in the dry run. A stale tracking session of a day long past is closed as DAY_ROLLED (the rule
 * where-trucks applies on every read) so an open session cannot hold a position for ever.
 *
 * ALSO DELETED WITH THE DAY'S POSITIONS: the cached live ETA (it holds the fix it was worked out from), the last
 * position on a closed tracking session, and the coordinates of the long stops in the summary (their place is kept as
 * a label instead). NEVER TOUCHED: pay, hours, shifts, route events, departures, money, deliveries, the sessions
 * themselves, and the summary row.
 *
 * SUMMARIES ARE BUILT EARLY TOO. Every closed day (two days old or more) that has none is summarized, oldest first,
 * so a day that cannot be summarized is found within days, not on day 90. That is part of "run" and is gated by the
 * same setting: with no period chosen the job does nothing at all.
 *
 * BOUNDED. At most `maxSummaries` days built, `maxRows` rows deleted (`batchSize` per statement) and `budgetMs` of
 * wall time per run. A run that stopped at a bound says more:true and the next one carries on. Idempotent: a finished
 * day has no rows left to find, a complete summary is never rebuilt, and a rebuild can only widen it.
 *
 * ONE AUDIT ROW PER RUN (LOCATION_RETENTION_RUN, counts only, no position, no name), which is also the daily guard.
 *
 * THE DRY RUN (dryRunLocationRetention) is the same decisions with every write refused: it computes what would be
 * summarized and deleted and writes nothing, enforced by a read-only database wrapper rather than by care. */
import { newId } from './db.mjs';
import { businessToday, addDays } from './business-date.mjs';
import { locationSettings, daySamples, daySessions, persistDaySummary } from './where-trucks.mjs';
import { homeBasePoint } from './home-base.mjs';
import { sessionShouldEnd } from './location.mjs';
import { closeSession } from './tracking.mjs';
import { computeDayFacts, stripCoordinates, FACTS_VERSION } from './location-facts.mjs';

export const RETENTION_AUDIT_ACTION = 'LOCATION_RETENTION_RUN';
export const RETENTION_ENTITY = 'location_retention';
export const MIN_DAYS = 7;
/* The daily guard: a finished run is not repeated for this long. */
export const RETENTION_GUARD_HOURS = 20;
/* A day is summarized once it is this many days old, never while it could still be running. */
export const SUMMARIZE_AFTER_DAYS = 2;
/* A day whose summary failed is not retried for this long, so one bad day cannot cost every run. */
export const FLAG_RETRY_HOURS = 24;

/** The owner's period in days, or null when raw positions are kept. */
export function retentionDays(settings) {
  const v = settings ? settings.raw_retention_days : null;
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && /^\s*keep\s*$/i.test(v)) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= MIN_DAYS ? n : null;
}

/** The holds the owner set: [{ from, to, driver_id|null, reason }]. A malformed entry holds nothing, loudly nowhere. */
export async function locationHolds(db) {
  try {
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'location_holds'`).first();
    const list = row ? (JSON.parse(row.value_json).holds || []) : [];
    return (Array.isArray(list) ? list : []).filter((h) => h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.from)) &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(h.to))).map((h) => ({ from: h.from, to: h.to,
        driver_id: h.driver_id || null, reason: String(h.reason || '').slice(0, 120) }));
  } catch { return []; }
}
const heldBy = (holds, driverId, date) =>
  holds.some((h) => (!h.driver_id || h.driver_id === driverId) && date >= h.from && date <= h.to);

/** A database that refuses to write. The dry run uses it, so "no writes" is a property, not a promise. */
export function readOnly(db) {
  return {
    prepare(sql) {
      if (!/^\s*(SELECT|WITH)\b/i.test(String(sql))) throw new Error('READ_ONLY: refused a statement that is not a SELECT');
      return db.prepare(sql);
    },
    batch() { throw new Error('READ_ONLY: batch refused'); }
  };
}

const changes = async (stmt) => Number(((await stmt.run()) || {}).meta?.changes || 0);
const count = async (db, sql, ...a) => Number(((await db.prepare(sql).bind(...a).first()) || {}).n || 0);

/* ----- reading one driver-day --------------------------------------------------------------------------------- */
async function loadDayInputs(db, driverId, date) {
  /* STRICT READS. A read that fails must fail the day, not read as a day with no positions: this job deletes what
     it summarized, so "nothing found" has to mean nothing is there. */
  const good = await daySamples(db, driverId, date, { strict: true });
  const sessions = await daySessions(db, driverId, date, { strict: true });
  const c = await db.prepare(
    `SELECT COUNT(*) AS n_rows,
            SUM(CASE WHEN quality = 'GOOD' THEN 1 ELSE 0 END) AS n_good,
            SUM(CASE WHEN quality = 'QUARANTINED' THEN 1 ELSE 0 END) AS n_bad,
            SUM(CASE WHEN speed_basis = 'DEVICE' THEN 1 ELSE 0 END) AS n_dev
       FROM driver_locations WHERE driver_id = ? AND delivery_date = ?`).bind(driverId, date).first();
  const { results: src = [] } = await db.prepare(
    `SELECT source, COUNT(*) AS n FROM driver_locations WHERE driver_id = ? AND delivery_date = ? GROUP BY source`)
    .bind(driverId, date).all();
  const by_source = {};
  for (const r of src) by_source[String(r.source || 'UNKNOWN')] = Number(r.n);
  const route = await db.prepare(
    `SELECT id, version FROM routes WHERE driver_id = ? AND route_date = ? AND status = 'APPROVED'
      ORDER BY updated_at DESC LIMIT 1`).bind(driverId, date).first();
  let stops = [];
  if (route) {
    const { results = [] } = await db.prepare(
      `SELECT s.id AS route_stop_id, s.order_id, s.stop_sequence, s.status, s.load_index,
              o.geocode_lat AS lat, o.geocode_lng AS lng
         FROM route_stops s JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ? ORDER BY s.stop_sequence`).bind(route.id).all();
    stops = results.map((s, i) => ({ ...s, number: i + 1 }))
      .filter((s) => !['CANCELED', 'SKIPPED'].includes(String(s.status || '').toUpperCase()));
  }
  const home = await homeBasePoint(db);
  /* The fixes the summary is built from must be every good fix the table holds for the day. */
  if (good.length !== (Number(c.n_good) || 0)) throw new Error('SAMPLES_MISMATCH');
  return {
    good, sessions, route, stops,
    barn: home && Number.isFinite(home.latitude) ? { lat: home.latitude, lng: home.longitude } : null,
    counts: { rows: Number(c.n_rows) || 0, good: Number(c.n_good) || 0, quarantined: Number(c.n_bad) || 0,
              device_speed: Number(c.n_dev) || 0, by_source }
  };
}

async function noteFlag(db, driverId, date, flag, nowIso) {
  await db.prepare(
    `INSERT INTO driver_location_day_summary (driver_id, delivery_date, computed_at, status, retention_flag, retention_flag_at)
     VALUES (?, ?, ?, 'OPEN', ?, ?)
     ON CONFLICT(driver_id, delivery_date) DO UPDATE SET retention_flag = excluded.retention_flag,
       retention_flag_at = excluded.retention_flag_at`).bind(driverId, date, nowIso, flag, nowIso).run();
}

/* Make sure the day has complete facts. Returns { state } where state is one of
     COMPLETE        already complete and covers every row now in the table (nothing written)
     BUILT           built and marked complete just now
     WOULD_BUILD     (dry run) would build
     FAILED          the build threw: flagged SUMMARY_FAILED (or would be)
     FLAG_WAITING    flagged SUMMARY_FAILED within the last FLAG_RETRY_HOURS: left alone
     LATE_ROWS       rows exist that the summary was not built from and deletion has begun: the rows it covers are
                     deleted, the extra rows are kept and the day is flagged (it can no longer be rebuilt whole) */
async function ensureFacts(db, driverId, date, { write, now }) {
  const row = await db.prepare(
    `SELECT facts_version, facts_complete_at, raw_rows, raw_deleted_rows, retention_flag, retention_flag_at
       FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`).bind(driverId, date).first();
  const rows = await count(db, `SELECT COUNT(*) AS n FROM driver_locations WHERE driver_id = ? AND delivery_date = ?`,
    driverId, date);
  if (row && row.facts_complete_at) {
    const deleted = Number(row.raw_deleted_rows) || 0;
    if (deleted > 0) {
      const covered = Number(row.raw_rows || 0) - deleted;
      return rows > covered ? { state: 'LATE_ROWS', rows, covered } : { state: 'COMPLETE', rows };
    }
    if (Number(row.facts_version) >= FACTS_VERSION && rows <= Number(row.raw_rows || 0)) return { state: 'COMPLETE', rows };
  }
  if (row && row.retention_flag === 'SUMMARY_FAILED' && row.retention_flag_at &&
      now - Date.parse(row.retention_flag_at) < FLAG_RETRY_HOURS * 3600000) return { state: 'FLAG_WAITING', rows };

  const startedAt = new Date(now).toISOString();
  try {
    const inp = await loadDayInputs(db, driverId, date);
    /* A session still open for a day this old is dead. Close it by the rule the screen already uses. */
    const open = inp.sessions.filter((s) => !s.ended_at);
    let rolled = 0;
    for (const s of open) {
      const end = sessionShouldEnd(s, { now, today: businessToday(now) });
      if (!end) throw new Error('SESSION_OPEN');
      if (write) { const c = await closeSession(db, s.id, end.ended_by); s.ended_at = c.ended_at; s.ended_by = c.ended_by; }
      else { s.ended_at = startedAt; }
      rolled++;
    }
    const built = computeDayFacts({ samples: inp.good, counts: inp.counts, stops: inp.stops, route: inp.route,
                                    barn: inp.barn, sessions: inp.sessions.length });
    if (!write) return { state: 'WOULD_BUILD', rows, rolled };
    const isPractice = inp.sessions.length > 0 && inp.sessions.every((s) => !!s.is_practice);
    await persistDaySummary(db, driverId, date, built.summary,
      { status: 'FINAL', isPractice, sessions: inp.sessions.length });
    /* The marker is written with the facts in one statement, stamped with the moment BEFORE the rows were read. */
    await db.prepare(
      `UPDATE driver_location_day_summary
          SET facts_version = ?, facts_json = ?, facts_complete_at = ?, raw_rows = ?, quarantined_rows = ?,
              p95_speed_mps = ?, barn_left_at = ?, barn_returned_at = ?, retention_flag = NULL, retention_flag_at = NULL
        WHERE driver_id = ? AND delivery_date = ?`)
      .bind(FACTS_VERSION, JSON.stringify(built.facts), startedAt, inp.counts.rows, inp.counts.quarantined,
            built.p95_speed_mps, built.barn_left_at, built.barn_returned_at, driverId, date).run();
    return { state: 'BUILT', rows, rolled };
  } catch (e) {
    if (write) await noteFlag(db, driverId, date, 'SUMMARY_FAILED', startedAt).catch(() => null);
    return { state: 'FAILED', rows, why: String((e && e.message) || e).slice(0, 40) };
  }
}

/* Delete the day's raw rows in bounded batches, each statement refusing any row not covered by a complete summary. */
export async function deleteDayRows(db, driverId, date, { budget, batchSize, now }) {
  const stamp = new Date(now).toISOString();
  /* Coordinates of the long stops go first: their place is already in facts_json. */
  const sum = await db.prepare(
    `SELECT idle_gaps_json FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`)
    .bind(driverId, date).first();
  const stripped = stripCoordinates(sum && sum.idle_gaps_json);
  if (stripped !== null && stripped !== (sum && sum.idle_gaps_json)) {
    await db.prepare(`UPDATE driver_location_day_summary SET idle_gaps_json = ? WHERE driver_id = ? AND delivery_date = ?`)
      .bind(stripped, driverId, date).run();
  }
  let gone = 0;
  while (budget - gone > 0) {
    const ask = Math.min(batchSize, budget - gone);
    const n = await changes(db.prepare(
      `DELETE FROM driver_locations WHERE rowid IN (
         SELECT l.rowid FROM driver_locations l
           JOIN driver_location_day_summary s ON s.driver_id = l.driver_id AND s.delivery_date = l.delivery_date
          WHERE l.driver_id = ? AND l.delivery_date = ?
            AND s.facts_complete_at IS NOT NULL AND s.facts_version >= ?
            AND l.created_at <= s.facts_complete_at
          LIMIT ?)`).bind(driverId, date, FACTS_VERSION, ask));
    if (n > 0) {
      gone += n;
      await db.prepare(
        `UPDATE driver_location_day_summary SET raw_deleted_rows = raw_deleted_rows + ?, raw_deleted_at = ?
          WHERE driver_id = ? AND delivery_date = ?`).bind(n, stamp, driverId, date).run();
    }
    if (n < ask) break;
  }
  return gone;
}

const LIVE_ETA_WHERE = `delivery_date < ? AND NOT EXISTS (SELECT 1 FROM driver_locations l
   WHERE l.driver_id = driver_live_eta.driver_id AND l.delivery_date = driver_live_eta.delivery_date)`;
const SESSION_WHERE = `delivery_date < ? AND ended_at IS NOT NULL AND last_lat IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM driver_locations l WHERE l.driver_id = driver_tracking_sessions.driver_id
                     AND l.delivery_date = driver_tracking_sessions.delivery_date)`;

async function lastRun(db) {
  try {
    return await db.prepare(
      `SELECT created_at, after_json FROM audit_log
        WHERE entity_type = ? AND entity_id = 'raw' AND action = ? ORDER BY created_at DESC LIMIT 1`)
      .bind(RETENTION_ENTITY, RETENTION_AUDIT_ACTION).first();
  } catch { return null; }
}

/**
 * The job. The notifier cron calls it every 15 minutes; it does nothing unless the owner chose a period, runs at most
 * once per RETENTION_GUARD_HOURS unless the last run stopped at a bound or `force` is set.
 *
 * With `dryRun` it makes the same decisions and writes nothing (the database it is given is wrapped read-only), for
 * `days` (default: the owner's setting, else 90), without the daily guard and without needing the setting.
 */
export async function runLocationRetention(db, { now = Date.now(), force = false, dryRun = false, days = null,
    batchSize = 500, maxRows = 5000, maxSummaries = 8, maxDays = 200, budgetMs = 12000 } = {}) {
  const settings = await locationSettings(db);
  const setDays = retentionDays(settings);
  const useDays = dryRun ? (days || setDays || 90) : setDays;
  if (!dryRun && useDays === null) return { ran: false, reason: 'KEEP', days: null };
  if (!dryRun && !force) {
    const last = await lastRun(db);
    if (last) {
      let more = false;
      try { more = !!JSON.parse(last.after_json || '{}').more; } catch { more = false; }
      const age = (now - Date.parse(last.created_at)) / 3600000;
      if (!more && age >= 0 && age < RETENTION_GUARD_HOURS) {
        return { ran: false, reason: 'RAN_RECENTLY', days: useDays, last_run_at: last.created_at };
      }
    }
  }
  const write = !dryRun;
  const dbx = write ? db : readOnly(db);
  const t0 = Date.now();
  const today = businessToday(now);
  const cutoff = addDays(today, -useDays);              // a day strictly before this is past the period
  const recentCut = addDays(today, -SUMMARIZE_AFTER_DAYS);
  const holds = await locationHolds(dbx);
  const out = {
    days: useDays, cutoff, dry_run: dryRun, candidates: 0,
    summaries_built: 0, summaries_already: 0, summaries_failed: 0, flag_waiting: 0, late_rows: 0,
    sessions_rolled: 0, held: 0, driver_days_deleted: 0, deleted: 0, rows_to_delete: 0,
    live_eta_deleted: 0, sessions_scrubbed: 0, more: false, errors: 0
  };

  /* Old days always; recent closed days only while they have no complete summary. Oldest first. */
  const { results: cand = [] } = await dbx.prepare(
    `SELECT l.driver_id, l.delivery_date, COUNT(*) AS n
       FROM driver_locations l
       LEFT JOIN driver_location_day_summary s ON s.driver_id = l.driver_id AND s.delivery_date = l.delivery_date
      WHERE l.delivery_date <= ? AND (l.delivery_date < ? OR s.facts_complete_at IS NULL)
      GROUP BY l.driver_id, l.delivery_date
      ORDER BY l.delivery_date ASC, l.driver_id ASC
      LIMIT ?`).bind(recentCut, cutoff, maxDays + 1).all();
  if (cand.length > maxDays) { out.more = true; cand.length = maxDays; }
  out.candidates = cand.length;

  let summaries = dryRun ? Infinity : maxSummaries;
  let rowBudget = maxRows;
  for (const d of cand) {
    if (Date.now() - t0 > budgetMs) { out.more = true; break; }
    const old = d.delivery_date < cutoff;
    const held = old && heldBy(holds, d.driver_id, d.delivery_date);
    const needBuild = await (async () => {
      const r = await dbx.prepare(`SELECT facts_complete_at FROM driver_location_day_summary WHERE driver_id = ? AND delivery_date = ?`)
        .bind(d.driver_id, d.delivery_date).first();
      return !(r && r.facts_complete_at);
    })();
    if (needBuild && summaries <= 0) { out.more = true; if (old) continue; else break; }
    if (old && !held && rowBudget <= 0) { out.more = true; break; }
    const f = await ensureFacts(dbx, d.driver_id, d.delivery_date, { write, now });
    if (f.state === 'BUILT' || f.state === 'WOULD_BUILD') { out.summaries_built++; summaries--; }
    else if (f.state === 'COMPLETE') out.summaries_already++;
    else if (f.state === 'FAILED') { out.summaries_failed++; summaries--; }
    else if (f.state === 'FLAG_WAITING') out.flag_waiting++;
    else if (f.state === 'LATE_ROWS') out.late_rows++;
    out.sessions_rolled += f.rolled || 0;
    if (!old) continue;
    if (held) { out.held++; continue; }
    if (!['COMPLETE', 'BUILT', 'WOULD_BUILD', 'LATE_ROWS'].includes(f.state)) continue;
    if (dryRun) {
      out.rows_to_delete += f.state === 'LATE_ROWS' ? Number(f.covered) : Number(d.n);
      if (f.state !== 'LATE_ROWS') out.driver_days_deleted++;
      continue;
    }
    try {
      const gone = await deleteDayRows(db, d.driver_id, d.delivery_date, { budget: rowBudget, batchSize, now });
      rowBudget -= gone; out.deleted += gone;
      const left = await count(db, `SELECT COUNT(*) AS n FROM driver_locations WHERE driver_id = ? AND delivery_date = ?`,
        d.driver_id, d.delivery_date);
      if (left === 0) out.driver_days_deleted++;
      else if (rowBudget > 0) {
        /* Nothing is bounding us and rows remain: they were not covered by the summary. Keep and flag. */
        out.late_rows++; await noteFlag(db, d.driver_id, d.delivery_date, 'LATE_ROWS', new Date(now).toISOString()).catch(() => null);
      } else { out.more = true; break; }
    } catch { out.errors++; }
  }

  /* The cached ETA and a closed session's last position are positions too, and go with a day whose rows are gone. */
  if (dryRun) {
    out.live_eta_deleted = await count(dbx, `SELECT COUNT(*) AS n FROM driver_live_eta WHERE ` + LIVE_ETA_WHERE, cutoff).catch(() => 0);
    out.sessions_scrubbed = await count(dbx, `SELECT COUNT(*) AS n FROM driver_tracking_sessions WHERE ` + SESSION_WHERE, cutoff).catch(() => 0);
    const tot = await dbx.prepare(
      `SELECT COUNT(*) AS n, MIN(delivery_date) AS oldest FROM driver_locations`).first();
    out.raw_rows_total = Number((tot && tot.n) || 0);
    out.oldest_raw_date = (tot && tot.oldest) || null;
    out.first_eligible_on = out.oldest_raw_date ? addDays(out.oldest_raw_date, useDays + 1) : null;
    out.flagged_days = await count(dbx, `SELECT COUNT(*) AS n FROM driver_location_day_summary WHERE retention_flag IS NOT NULL`).catch(() => 0);
    out.truncated = out.more;
    return { ran: false, dry_run: true, ...out };
  }
  out.live_eta_deleted = await changes(db.prepare(`DELETE FROM driver_live_eta WHERE ` + LIVE_ETA_WHERE).bind(cutoff)).catch(() => 0);
  out.sessions_scrubbed = await changes(db.prepare(
    `UPDATE driver_tracking_sessions SET last_lat = NULL, last_lng = NULL, last_accuracy_m = NULL WHERE ` + SESSION_WHERE)
    .bind(cutoff)).catch(() => 0);

  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     VALUES (?, 'SYSTEM', 'location-retention', ?, ?, 'raw', NULL, ?, ?)`
  ).bind(newId('aud'), RETENTION_AUDIT_ACTION, RETENTION_ENTITY, JSON.stringify(out), new Date(now).toISOString()).run();
  return { ran: true, ...out };
}

/** The same decisions with every write refused. `days` defaults to the owner's setting, else 90. */
export async function dryRunLocationRetention(db, { now = Date.now(), days = null, ...rest } = {}) {
  const settings = await locationSettings(db);
  const r = await runLocationRetention(db, { now, dryRun: true, days, maxDays: 100, budgetMs: 15000, ...rest });
  return { setting: retentionDays(settings), ...r };
}
