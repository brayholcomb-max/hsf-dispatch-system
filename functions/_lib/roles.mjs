/* Who actually drives.

   The roster holds everyone who works: people who split wood, people who
   deliver it, and people who do both. Until 5.0F the app treated every row as a
   delivery driver, so a splitter appeared in the pairing list, in the route
   recommendations, and carried a driver training status that meant nothing.

   `role` is the business fact; `training_status` is a driver qualification.
   They are separate, and only the first decides whether someone belongs in a
   driver-shaped list at all. */

export const ROLES = ['DRIVER', 'SPLITTER', 'BOTH'];

/* Rows written before roles existed have no role, and every one of them is a
   delivery driver — so a missing role means DRIVER, never SPLITTER. Getting
   this backwards would quietly empty the roster. */
export const DRIVES_SQL = `(d.role IS NULL OR d.role IN ('DRIVER', 'BOTH'))`;

/* Same rule without a table alias, for queries that select FROM drivers. */
export const DRIVES_SQL_BARE = `(role IS NULL OR role IN ('DRIVER', 'BOTH'))`;

export function drives(row) {
  const r = String((row && row.role) || '').toUpperCase();
  return r === '' || r === 'DRIVER' || r === 'BOTH';
}

export function splitsOnly(row) {
  return String((row && row.role) || '').toUpperCase() === 'SPLITTER';
}

export function normalizeRole(raw) {
  const r = String(raw || '').toUpperCase().trim();
  return ROLES.includes(r) ? r : null;
}

/* What to call it on screen. */
export function roleLabel(row) {
  const r = String((row && row.role) || '').toUpperCase();
  if (r === 'SPLITTER') return 'SPLITTER';
  if (r === 'BOTH') return 'SPLITTER + DRIVER';
  return 'DRIVER';
}
