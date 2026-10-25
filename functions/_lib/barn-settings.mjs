/* THE BARN'S TWO NUMBERS ARE THE OWNER'S, NOT THE CODE'S (planner-fit-1, owner 2026-10-24 9:40 PM).
 *
 * Two planner rules were constants in optimizer/adapter.mjs:
 *
 *   reloadPositions = 1      "one truck loads at a time". The owner, 10/24: "The barn can handle two at a time to
 *                            load up." So the default is 2 now. On Sunday 10/25 that one bay is what refused Lowell's
 *                            two extra Juniors: his load was queued behind Warrick Frobisher's reload.
 *   dayLatestReturnMin = 19:00   the 7 PM barn rule: every truck back by then. The owner allows a late finish before
 *                            dark, so it is a setting; the default stays 19:00 so nothing changes until he sets it.
 *
 * Stored in `operator_settings` under `barn` (POST /api/operator/settings { key: 'barn', value }), read once per day
 * load by loadInputs(), and handed to every planner as assumption overrides (`inputs.assumptionOverrides`) — the
 * optimizer, the rolling repair, the barn-start repair, hand-order times and the approval preflight all read the same
 * two numbers. No migration: operator_settings is a key/value table.
 *
 * The MORNING session is still the crew loading together, one truck at a time with every pair of hands (barn.ts);
 * the positions are how many trucks can be loaded at once after that, for reloads and for a truck arriving while
 * another is loading. */

export const BARN_DEFAULTS = Object.freeze({
  /* Owner-stated 2026-10-24: two trucks can load at once. */
  load_positions: 2,
  /* The 7 PM rule, unchanged unless the owner sets it. */
  latest_return: '19:00'
});
export const BARN_KEY = 'barn';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/* One verdict per field, so the settings endpoint and any other writer refuse the same things. */
export function validateBarnSetting(k, v) {
  if (k === 'load_positions') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 4) return { ok: false, says: 'load_positions must be a whole number from 1 to 4' };
    return { ok: true, value: n };
  }
  if (k === 'latest_return') {
    const s = String(v || '').trim();
    const m = TIME_RE.exec(s);
    /* Not before 3 PM (a barn rule that ends a delivery day at lunch is a typo) and not past 10 PM. */
    if (!m || Number(m[1]) * 60 + Number(m[2]) < 15 * 60 || Number(m[1]) * 60 + Number(m[2]) > 22 * 60) {
      return { ok: false, says: 'latest_return must be a time from 15:00 to 22:00, like 19:00' };
    }
    return { ok: true, value: s };
  }
  return { ok: false, says: 'Unknown setting: ' + k };
}

export function barnFrom(value) {
  const v = value && typeof value === 'object' ? value : {};
  const pos = validateBarnSetting('load_positions', v.load_positions);
  const ret = validateBarnSetting('latest_return', v.latest_return);
  const latest = ret.ok ? ret.value : BARN_DEFAULTS.latest_return;
  const [h, m] = latest.split(':').map(Number);
  return { load_positions: pos.ok ? pos.value : BARN_DEFAULTS.load_positions, latest_return: latest,
    latest_return_min: h * 60 + m };
}

/* Never throws: a missing or corrupted row is the defaults. */
export async function readBarnSettings(db) {
  let row = null;
  try { row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(BARN_KEY).first(); }
  catch { row = null; }
  let v = null;
  try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return { ...barnFrom(v), stored: !!row };
}

/* What every planner passes to defaultAssumptions(). */
export function assumptionOverrides(barn) {
  const b = barn || barnFrom(null);
  return { reloadPositions: b.load_positions, dayLatestReturnMin: b.latest_return_min };
}
