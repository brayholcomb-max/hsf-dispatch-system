/* THE TRAILER HAS WOOD: YES / NO, SAID BY THE OFFICE (loading-clarity-1, owner Bray 2026-11-24 noon).
 *
 * "They should always be pulling from a trailer if it's in there." Nobody at the barn can know that from the app
 * unless the office says it, so it is one owner setting, `operator_settings` key `loading`:
 *
 *   { trailer_has_wood: false | true, trailer_set_at: ISO | null, trailer_set_by: identity | null }
 *
 * Default NO. The time and who said it are stamped by the server on every change, never typed. No migration:
 * operator_settings is a key/value table (barn-settings.mjs does the same). It reaches every driver's phone with the
 * route (route/current `route.loading`), read live, so a change at 10 AM reaches a phone already on the road on its
 * next check, and the phone's loading steps say "from the TRAILER" for every customer that is not a Senior and not
 * explicitly primary wood (pricing.js loadingSteps). */
import Pricing from '../../pricing.js';
import { getActiveStandards, forWood } from './standards.mjs';

export const LOADING_KEY = 'loading';
export const LOADING_DEFAULTS = Object.freeze({ trailer_has_wood: false, trailer_set_at: null, trailer_set_by: null });

export function loadingFrom(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {
    trailer_has_wood: v.trailer_has_wood === true,
    trailer_set_at: typeof v.trailer_set_at === 'string' && v.trailer_set_at ? v.trailer_set_at : null,
    trailer_set_by: typeof v.trailer_set_by === 'string' && v.trailer_set_by ? v.trailer_set_by : null
  };
}

/* Never throws: a missing or corrupted row is "no wood in the trailer". */
export async function readLoadingSettings(db) {
  let row = null;
  try { row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(LOADING_KEY).first(); }
  catch { row = null; }
  let v = null;
  try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return loadingFrom(v);
}

/* The rules every load follows, in the office's words (Operator TODAY), with the Senior pieces from the active list. */
export async function loadingRules(db, loading = null) {
  const l = loading || await readLoadingSettings(db);
  let seniorPieces = null;
  try {
    const std = await getActiveStandards(db);
    seniorPieces = Pricing.seniorDeliveryPieces(forWood(std, Pricing.DEFAULT_WOOD_TYPE).packages);
  } catch { seniorPieces = null; }
  return { ...l, senior_pieces: seniorPieces,
    words: Pricing.loadingRulesWords({ trailerHasWood: l.trailer_has_wood, seniorPieces }) };
}
