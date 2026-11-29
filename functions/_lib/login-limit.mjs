/* WRONG OPERATOR SECRETS ARE COUNTED AND LIMITED (security-1, owner 2026-11-29).

   The owner secret (env HSF_OPERATOR_TOKEN) is the Operator's one password: typed on the enrolment card,
   or sent as a bearer by the owner's scripts. It is long, but nothing limited guessing at it. Now every
   wrong secret is counted per network address, and once an address has LIMIT wrong tries inside WINDOW
   minutes it is refused with 429 for every secret attempt, the right secret included, until the window
   has passed. A phone that is already signed in never touches this: its device token (hsfo_...) is
   checked on its own path, and a revoked or unknown device token is not a guess at the secret.

   Same storage as the name-enrolment limit (name-enroll.mjs): audit_log rows of their own kind, keyed on
   a hash of the address, never the address itself, so there is no new table to migrate. */

import { nowIso } from './db.mjs';
import { limitsApply } from './http.mjs';

/* Its own hash (not auth.mjs's), because auth.mjs imports this file. */
async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const LIMIT = 10;
export const WINDOW_MINUTES = 60;
export const ENTITY = 'operator_secret_fail';

/* Cloudflare sets CF-Connecting-IP on every production request and a client cannot replace it. A request
   without one (a local test server) has no address to hold to account, so it is not counted: otherwise every
   test on one machine would share one bucket and the suites that check a wrong token is refused would lock
   the owner secret for the rest of the run. The limit's own test sends an address. */
function addressOf(request) {
  return String((request && request.headers && request.headers.get('CF-Connecting-IP')) || '').trim();
}
async function addressKey(request) {
  return sha256Hex('hsf-operator-secret-ip:' + addressOf(request));
}

/* Has this address used up its wrong tries? */
export async function secretLocked(db, request, env) {
  if (!db || !addressOf(request) || !limitsApply(env, request)) return false;
  const key = await addressKey(request);
  const cutoff = new Date(Date.now() - WINDOW_MINUTES * 60000).toISOString();
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = ? AND entity_id = ? AND created_at > ?`
  ).bind(ENTITY, key, cutoff).first().catch(() => null);
  return Number((row && row.n) || 0) >= LIMIT;
}

/* Count one wrong secret from this address (and sweep rows older than a day). */
export async function recordSecretFail(db, request, env) {
  if (!db || !addressOf(request) || !limitsApply(env, request)) return;
  const key = await addressKey(request);
  await db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, created_at)
     VALUES (?, 'SYSTEM', NULL, 'OPERATOR_SECRET_WRONG', ?, ?, ?)`
  ).bind('aud_sf_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), ENTITY, key, nowIso()).run().catch(() => null);
  await db.prepare(`DELETE FROM audit_log WHERE entity_type = ? AND created_at < ?`)
    .bind(ENTITY, new Date(Date.now() - 24 * 3600000).toISOString()).run().catch(() => null);
}

export const LOCKED_MESSAGE = 'Too many wrong secrets from this network. Wait an hour and try again.';
