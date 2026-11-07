/* THE PLANNER NUMBERS FROM THE 11/7 ON-TIME ANALYSIS (live-dispatch-1; HSF_RT2_private/analytics/
 * ON_TIME_ROOT_CAUSE_2026-11-07.md, fixes #2, #4, #5). ONE owner switch: operator_settings `planner_tuning` { on }.
 *
 *   drive time x 1.2 + 5 min per leg     clean legs ran 1.28x plan on 11/7 (season 1.2x over 41 legs), pull-out included
 *   custom fill service 19 + 45 x JE     Mr. Stanbury, 123 pieces (~0.77 JE): planned 26 min, took 48 (formula: 54)
 *   a driver's first routes              +30 min at the barn after his told time (90 in all) and +20 at his first stop
 *                                        (Barrett 11/7: 91 min at the barn with a trainer, 73 at Mr. Post)
 *   room before a window's end           30 / 45 / 60 min for a 1st / 2nd / 3rd-or-later stop, 60 right after a reload,
 *                                        priced in the solver ($0.60 a minute short, below a broken told window's $2), so
 *                                        it moves Mr. Mullingham earlier rather than leaving him 16 min before his 4:30 end
 *
 * OFF UNTIL THE OWNER TURNS IT ON. Each of these re-times every promise HSF makes (a later arrival on every leg, earlier
 * stops before window ends), so the night-before ranges move; that is a decision, not a deploy side effect. With it off
 * every planner plans exactly as before. The TIGHT_TO_WINDOW_END approval warning (window-slack.mjs) is on regardless.
 *
 *   POST /api/operator/settings { key: 'planner_tuning', value: { on: true } } */

export const PLANNER_TUNING_KEY = 'planner_tuning';
export const PLANNER_TUNING = Object.freeze({
  driveTimeFactor: 1.2,
  legPadMinutes: 5,
  customFillBaseMinutes: 19,
  customFillPerJEMinutes: 45,
  traineeExtraBarnMinutes: 30,
  traineeFirstStopExtraMinutes: 20,
  windowEndSlackMinutes: [30, 45, 60],
  windowEndSlackPenaltyPerMinute: 0.6
});

/* { on, overrides } — the assumption overrides to merge when on, {} when off. Never throws. */
export async function readPlannerTuning(db) {
  let on = false;
  try {
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(PLANNER_TUNING_KEY).first();
    const v = row ? JSON.parse(row.value_json || 'null') : null;
    on = !!(v && v.on === true);
  } catch { on = false; }
  return { on, overrides: on ? { ...PLANNER_TUNING, windowEndSlackMinutes: [...PLANNER_TUNING.windowEndSlackMinutes] } : {} };
}

/* A travel matrix that answers every leg x factor + pad (never a zero leg padded). Unchanged when the numbers are 1 and 0. */
export function tunedMatrix(matrix, factor = 1, pad = 0) {
  const f = Number(factor) || 1, p = Number(pad) || 0;
  if (!matrix || typeof matrix.minutes !== 'function' || (f === 1 && p === 0)) return matrix;
  return new Proxy(matrix, {
    get(target, prop) {
      if (prop === 'minutes') {
        return (i, j, t) => (i === j ? 0 : Math.round((target.minutes(i, j, t) * f + p) * 10) / 10);
      }
      if (prop === 'providerName') return String(target.providerName) + '+tuned';
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}
