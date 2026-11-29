/* Authentication for the two very different callers.

   OPERATOR — one shared secret held by one person, supplied as
   `Authorization: Bearer <token>` and compared against the
   HSF_OPERATOR_TOKEN secret. The secret is NEVER shipped inside any JS the
   browser downloads; the operator prototype asks for it and keeps it in
   sessionStorage on the operator's own device.

   DRIVER — each registered phone gets a high-entropy opaque token. Only the
   SHA-256 hash is stored, so a database dump does not yield working tokens.
   A driver token authorizes exactly one driver_id, and every driver query is
   filtered by that id — a driver can never read another driver's route or
   another customer's details.

   What should replace this later (documented in API_V1.md): Cloudflare Access
   or a real OIDC login for the operator, and short-lived signed device
   assertions (refresh-token style) for drivers, so a lost phone can be
   revoked without rotating anything else. The device-token table already
   supports revocation today via active = 0. */

import { nowIso } from './db.mjs';
import { secretLocked, recordSecretFail, LOCKED_MESSAGE } from './login-limit.mjs';

export const OPERATOR_ACTOR = 'OPERATOR';
export const DRIVER_ACTOR = 'DRIVER';

/* 5.0C — OPERATOR DEVICE TOKENS.

   A short human secret is never an API credential: four digits would be
   brute-forced in seconds. The device token is the only thing the server checks.

   The flow:
     1. ONE-TIME enrollment on a device: a tap on a name (name-enroll, when
        switched on), an already-enrolled device approving, or the high-entropy
        admin secret; identity BRAY or OPERATOR.
     2. The server mints a 32-byte device token and stores ONLY its SHA-256 hash.
     3. The phone keeps the token in local storage and opens straight in. The old
        local PIN gate (never transmitted, never checked here) was removed in
        Operator 5.0H.134 at the owner's request; nothing server-side changed.
     4. Every /api/operator call is checked by operatorAuth() below.
     5. Any device can be revoked from MORE → Operator devices.

   Every operator write records which identity did it. */
export function generateOperatorToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes));
  return 'hsfo_' + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* The short-code generator was removed in 5.0H.14. Nothing mints one any more:
   a phone is connected by its owner typing their name, asking for access, and
   an already-connected Operator approving that exact request. A short code was
   a shared secret travelling by text message and read aloud across a barn — the
   approval flow is both safer and one fewer thing for anyone to do. */

function bearer(request) {
  const raw = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return m ? m[1].trim() : '';
}

/* Constant-time comparison. Workers have no crypto.timingSafeEqual, so this
   compares every byte regardless of where the first difference is. */
export function safeEqual(a, b) {
  const x = String(a), y = String(b);
  let diff = x.length === y.length ? 0 : 1;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* Generate a device token. 32 random bytes, base64url — opaque to the client,
   never derived from the driver's name or phone. */
export function generateDeviceToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let b64 = btoa(String.fromCharCode(...bytes));
  return 'hsfd_' + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* Synchronous guard kept for the admin-secret path only. */
export function operatorGuard(context) {
  const secret = context.env && context.env.HSF_OPERATOR_TOKEN;
  if (!secret) {
    return { error: 'NOT_CONFIGURED', message: 'HSF_OPERATOR_TOKEN is not set for this deployment' };
  }
  const token = bearer(context.request);
  if (!token || !safeEqual(token, secret)) {
    return { error: 'UNAUTHORIZED', message: 'Operator token required' };
  }
  return null;
}

/* The real guard used by every operator endpoint from 5.0C on.

   Accepts EITHER:
     * an enrolled operator DEVICE token (normal daily use), or
     * the admin secret (emergency/enrollment fallback).

   Returns { identity, deviceId } so writes can be attributed to BRAY or
   OPERATOR, or an { error } shape. */
export async function operatorAuth(context, db) {
  const token = bearer(context.request);
  if (!token) return { error: 'UNAUTHORIZED', message: 'Operator sign-in required' };

  const secret = context.env && context.env.HSF_OPERATOR_TOKEN;
  /* A bearer that is not a device token (hsfo_ Operator, hsfd_ driver) is an attempt at the owner secret.
     Those are limited per network address (login-limit.mjs, security-1): past the limit even the right
     secret is refused until the window passes, and every wrong one is counted. */
  const secretAttempt = !!secret && token.indexOf('hsfo_') !== 0 && token.indexOf('hsfd_') !== 0;
  if (secretAttempt && db && await secretLocked(db, context.request, context.env)) {
    return { error: 'RATE_LIMITED', message: LOCKED_MESSAGE };
  }
  if (secret && safeEqual(token, secret)) {
    return { identity: 'ADMIN', deviceId: null, via: 'ADMIN_SECRET' };
  }
  if (secretAttempt && db) await recordSecretFail(db, context.request, context.env);

  if (db && token.indexOf('hsfo_') === 0) {
    const hash = await sha256Hex(token);
    const row = await db.prepare(
      `SELECT id, identity FROM operator_devices WHERE device_token_hash = ? AND active = 1`
    ).bind(hash).first();
    if (row) {
      /* "Last seen" is bookkeeping, not an answer anybody is waiting for: when the platform can
         finish it after the response (waitUntil), it does, and the request stops paying a D1
         round trip for it (OCP1). Without waitUntil it is awaited exactly as before. */
      const seen = db.prepare(`UPDATE operator_devices SET last_seen_at = ? WHERE id = ?`)
        .bind(nowIso(), row.id).run();
      if (context && typeof context.waitUntil === 'function') context.waitUntil(seen.catch(() => null));
      else await seen;
      return { identity: row.identity, deviceId: row.id, via: 'DEVICE_TOKEN' };
    }
  }

  return { error: 'UNAUTHORIZED', message: 'Operator sign-in required' };
}

/* Resolves a driver device token to { driverId, deviceId } or an error shape.
   Also refreshes last_seen_at, which is how the operator can tell whether a
   driver's phone has actually checked in. */
export async function driverGuard(context, db) {
  const token = bearer(context.request);
  if (!token) return { error: 'UNAUTHORIZED', message: 'Device token required' };

  const hash = await sha256Hex(token);
  const row = await db.prepare(
    `SELECT d.id AS device_id, d.driver_id, dr.active AS driver_active
       FROM driver_devices d
       JOIN drivers dr ON dr.id = d.driver_id
      WHERE d.device_token_hash = ? AND d.active = 1`
  ).bind(hash).first();

  if (!row) return { error: 'UNAUTHORIZED', message: 'Unknown or revoked device token' };
  if (!row.driver_active) return { error: 'FORBIDDEN', message: 'This driver is not active' };

  await db.prepare(`UPDATE driver_devices SET last_seen_at = ? WHERE id = ?`)
    .bind(nowIso(), row.device_id).run();

  return { driverId: row.driver_id, deviceId: row.device_id };
}
