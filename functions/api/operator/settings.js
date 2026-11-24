/* /api/operator/settings — business timing the owner controls.

   Deliberately small. Things that are genuinely the owner's call live here so
   changing them does not require a deploy; things that are a business RULE
   (payment before review, one standards revision per approval) do not, because
   those should not be quietly adjustable.

     GET            → current settings, with defaults filled in
     POST { key, value }  → update one group */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, audit } from '../../_lib/db.mjs';
import { PAY_START_BASES } from '../../_lib/shift-evidence.mjs';
import { validBatchSize } from '../../_lib/repeat-revenue.mjs';
import { BARN_DEFAULTS, validateBarnSetting } from '../../_lib/barn-settings.mjs';
import { DEFAULT_WEIGHTS as SCORECARD_WEIGHTS, weightProblem } from '../../_lib/driver-scorecard.mjs';
import { LOADING_DEFAULTS, loadingRules, loadingFrom } from '../../_lib/loading-settings.mjs';

const DEFAULTS = {
  communications: {
    /* Hours an unacknowledged order may sit before TODAY calls it OVERDUE.
       The owner's rule is same-day, or the following morning if it came in
       late, so 18 hours is that rule expressed conservatively. */
    ack_due_hours: 18,
    /* When the day-before update should be out by. */
    day_before_send_by: '18:00'
  },
  /* DRIVER LOCATION RETENTION (driver-location-1). The owner's decision, recorded here so it can
     be made without a deploy. null means keep raw positions; a number is the owner's chosen
     period in days (owner 2026-10-07 and 2026-10-15: 90). Once it is a number the notifier cron
     (location-retention.mjs) summarizes each day older than that, then deletes its raw positions.
     Day summaries and session records are kept regardless (HSF_LOCATION_PRIVACY.md). */
  location: {
    raw_retention_days: null
  },
  /* HOLDS ON THAT DELETION. A dispute or an incident about a day: its raw positions are kept, whatever the
     period says, until the hold is removed. Each hold is { from, to, driver_id (optional), reason }, dates
     inclusive and YYYY-MM-DD. This group is separate from `location` on purpose: a POST replaces a whole
     group, and choosing the period must never wipe a hold. */
  location_holds: {
    holds: []
  },
  /* WHEN PAY STARTS (timekeeping-1; decided by the owner 2026-10-11). The rule is the barn time Bray TOLD the driver
     (TOLD_BARN_TIME, shift-evidence.mjs + told-barn-time.mjs), and null means exactly that. An explicit BARN_ARRIVAL (the
     first barn tap of the day) or ROUTE_DEPARTURE (the truck leaving) is only an override he may still set. */
  pay: {
    start_basis: null
  },
  /* REORDER TEXTS A DAY (owner change 9, 2026-10-16). Customer messages shows Lyle this many reorder
     texts as today's batch (every one already marked sent today counts against it); the rest wait
     behind SHOW THE REST. A whole number from 1 to 200. Nothing is ever sent by HSF. */
  reorder: {
    daily_batch: 25
  },
  /* THE OWNERS' OWN NUMBERS (operator-redesign-1, Help "Call Bray", O9). Saved once from Help, for both phones; null
     until somebody types it. 555-123-4567, or empty to clear. */
  owners: {
    bray_phone: null,
    lyle_phone: null
  },
  /* THE BARN (planner-fit-1, owner 2026-10-24: "The barn can handle two at a time to load up"). How many trucks load
     at once (1-4, default 2) and the time every truck is back at the barn (15:00-22:00, default 19:00, the 7 PM rule).
     Every planner reads these through loadInputs(); see _lib/barn-settings.mjs. */
  barn: { ...BARN_DEFAULTS },
  /* THE DRIVER SCORECARD'S WEIGHTS (driver-scorecard-1, owner 2026-11-01). How much each category counts in a driver's
     composite on "Drivers: who's best": whole numbers 0-100 (they need not add to 100; the composite divides by their sum).
     All four at zero reads as the defaults. See _lib/driver-scorecard.mjs. */
  scorecard: { ...SCORECARD_WEIGHTS },
  /* THE 11/7 ON-TIME PLANNER NUMBERS (live-dispatch-1, planner-tuning.mjs): off until the owner turns them on. */
  planner_tuning: { on: false },
  /* THE TRAILER HAS WOOD (loading-clarity-1, owner 2026-11-24: "they should always be pulling from a trailer if it's in
     there"). Yes / no, default no; the time and who said it are stamped here, never typed. See _lib/loading-settings.mjs. */
  loading: { ...LOADING_DEFAULTS }
};

const NUMERIC = { ack_due_hours: [1, 72] };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const { results = [] } = await db.prepare(
    `SELECT key, value_json, updated_at, updated_by FROM operator_settings`
  ).all();

  const out = JSON.parse(JSON.stringify(DEFAULTS));
  const meta = {};
  for (const row of results) {
    try {
      if (out[row.key]) Object.assign(out[row.key], JSON.parse(row.value_json));
      else out[row.key] = JSON.parse(row.value_json);
      meta[row.key] = { updated_at: row.updated_at, updated_by: row.updated_by };
    } catch { /* a corrupted row falls back to the default rather than 500ing */ }
  }

  /* loading-clarity-1: the loading rules line for TODAY, in words, with the Senior pieces from the active list. */
  const rules = await loadingRules(db, loadingFrom(out.loading)).catch(() => null);
  return ok({ settings: out, defaults: DEFAULTS, updated: meta, loading_rules: rules });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const key = String(body.key || '').trim();
  if (!DEFAULTS[key]) return badRequest('Unknown settings group: ' + key);
  const value = body.value;
  if (!value || typeof value !== 'object') return badRequest('value must be an object');

  /* Validate before storing: a bad time string here would make every due card
     read OVERDUE, which is the kind of quiet wrongness that erodes trust in the
     whole screen. */
  const merged = { ...DEFAULTS[key] };
  for (const [k, v] of Object.entries(value)) {
    if (!(k in DEFAULTS[key])) return badRequest('Unknown setting: ' + k);
    if (k === 'raw_retention_days') {
      if (v === null || v === '' || v === undefined) { merged[k] = null; continue; }
      const n = Number(v);
      if (!Number.isInteger(n) || n < 7 || n > 3650) {
        return badRequest('raw_retention_days must be empty (keep) or a whole number of days from 7 to 3650');
      }
      merged[k] = n;
    } else if (k === 'holds') {
      if (!Array.isArray(v) || v.length > 100) return badRequest('holds must be a list of at most 100 holds');
      const DATE = /^\d{4}-\d{2}-\d{2}$/, clean = [];
      for (const h of v) {
        if (!h || !DATE.test(String(h.from)) || !DATE.test(String(h.to)) || String(h.from) > String(h.to)) {
          return badRequest('each hold needs from and to dates (YYYY-MM-DD, from no later than to)');
        }
        clean.push({ from: String(h.from), to: String(h.to),
          driver_id: h.driver_id ? String(h.driver_id).slice(0, 64) : null,
          reason: String(h.reason || '').slice(0, 120) });
      }
      merged[k] = clean;
    } else if (NUMERIC[k]) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < NUMERIC[k][0] || n > NUMERIC[k][1]) {
        return badRequest(k + ' must be between ' + NUMERIC[k][0] + ' and ' + NUMERIC[k][1]);
      }
      merged[k] = n;
    } else if (k === 'daily_batch') {
      const n = validBatchSize(v);
      if (n === null) return badRequest('daily_batch must be a whole number from 1 to 200');
      merged[k] = n;
    } else if (k === 'bray_phone' || k === 'lyle_phone') {
      if (v === null || v === '' || v === undefined) { merged[k] = null; continue; }
      let d = String(v).replace(/\D/g, '');
      if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
      if (d.length !== 10) return badRequest(k + ' must be a 10-digit phone number (or empty)');
      merged[k] = d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    } else if (k === 'start_basis') {
      if (v === null || v === '' || v === undefined) { merged[k] = null; continue; }
      const b = String(v).trim().toUpperCase();
      if (!PAY_START_BASES.includes(b)) {
        return badRequest('start_basis must be TOLD_BARN_TIME, BARN_ARRIVAL or ROUTE_DEPARTURE (or empty: the told barn time)');
      }
      merged[k] = b;
    } else if (k === 'load_positions' || k === 'latest_return') {
      const v2 = validateBarnSetting(k, v);
      if (!v2.ok) return badRequest(v2.says);
      merged[k] = v2.value;
    } else if (key === 'scorecard') {
      const why = weightProblem(k, v);
      if (why) return badRequest(why);
      merged[k] = Number(v);
    } else if (key === 'planner_tuning' && k === 'on') {
      if (v !== true && v !== false) return badRequest('planner_tuning.on must be true or false');
      merged[k] = v;
    } else if (key === 'loading') {
      /* Only the yes / no is the office's to say; when and who are the server's. */
      if (k === 'trailer_set_at' || k === 'trailer_set_by') continue;
      if (v !== true && v !== false) return badRequest('loading.trailer_has_wood must be true or false');
      merged[k] = v;
    } else if (k === 'day_before_send_by') {
      if (!TIME_RE.test(String(v))) return badRequest('day_before_send_by must look like 18:00');
      merged[k] = String(v);
    } else {
      merged[k] = v;
    }
  }

  const ts = nowIso();
  if (key === 'loading') {
    if (typeof merged.trailer_has_wood !== 'boolean') return badRequest('loading.trailer_has_wood must be true or false');
    merged.trailer_set_at = ts;
    merged.trailer_set_by = actor.identity;
  }
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json,
       updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(key, JSON.stringify(merged), ts, actor.identity).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'SETTINGS_UPDATE',
    entityType: 'operator_settings', entityId: key, after: merged
  });

  return ok({ key, settings: merged, updated_by: actor.identity, updated_at: ts });
});
