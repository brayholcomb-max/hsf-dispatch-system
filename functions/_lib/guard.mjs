/* One place for the operator guard so every endpoint answers identically.

   5.0C: guards are ASYNC because an enrolled operator DEVICE token is looked up
   in D1. `opGuard(context)` (sync, admin-secret only) is kept for the enrollment
   endpoint itself, which cannot require a device token to create the first one. */

import { unauthorized, fail, requireDb } from './http.mjs';
import { operatorGuard, operatorAuth } from './auth.mjs';

export function opGuardAdminOnly(context) {
  const g = operatorGuard(context);
  if (!g) return null;
  return g.error === 'NOT_CONFIGURED'
    ? fail(503, 'NOT_CONFIGURED', g.message)
    : unauthorized(g.message);
}

/* Returns { denied } to return immediately, or { actor } to proceed. */
export async function requireOperator(context) {
  const db = requireDb(context.env);
  const who = await operatorAuth(context, db);
  if (who.error === 'RATE_LIMITED') return { denied: fail(429, 'TOO_MANY_TRIES', who.message), db };
  if (who.error) return { denied: unauthorized(who.message), db };
  return { actor: who, db };
}

/* Back-compat shim: existing endpoints call opGuard(context) synchronously.
   They are migrated to requireOperator one by one; until then this keeps the
   admin-secret path working. */
export function opGuard(context) { return opGuardAdminOnly(context); }
