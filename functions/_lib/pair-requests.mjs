/* Approve-once pairing — the rules both flows share.

   A phone identifies itself (a driver picks their name, an operator picks Bray
   or Harlan), asks, and waits. Someone already trusted approves. Only then does
   a credential exist.

   The two flows are written once here because the failure mode of duplicating
   them is that one of them quietly forgets a check. */

import { sha256Hex } from './auth.mjs';
import { nowIso } from './db.mjs';

/* Long enough that guessing is not a strategy, short enough to type nowhere —
   the phone generates it, keeps it, and never shows it to anyone. */
export const REQUEST_TTL_MINUTES = 30;

/* A request is worth approving for half an hour. After that the driver is
   probably standing somewhere else and should ask again. */
export function expiryIso(minutes = REQUEST_TTL_MINUTES) {
  return new Date(Date.now() + minutes * 60000).toISOString();
}

export function isExpired(row, at = Date.now()) {
  return new Date(row.expires_at).getTime() < at;
}

/* What a phone is allowed to call itself. Free text from an unauthenticated
   caller is displayed to the Operator, so it is length-capped and stripped of
   control characters.

   Ordinary punctuation is KEPT. An earlier version allowed only ASCII, which
   quietly ate the middle dot the apps themselves use as a separator and turned
   "iPhone / Safari" into a double space. The label is HTML-escaped where it is
   rendered, so what is actually worth removing here is control characters and
   line breaks, not typography. */
export function cleanLabel(raw) {
  const s = String(raw || '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, 60) || 'phone';
}

/* Coarse hint used ONLY to rate limit. Never displayed, never stored beyond
   this purpose, and deliberately not a precise fingerprint. */
export function clientHint(request) {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const ua = request.headers.get('User-Agent') || '';
  return (ip + '|' + ua).slice(0, 180);
}

export async function nonceHash(nonce) {
  return sha256Hex('hsf-pair-nonce:' + String(nonce || ''));
}

/* A nonce that cannot be brute forced from the outside. */
export function looksLikeNonce(nonce) {
  const s = String(nonce || '');
  return s.length >= 24 && /^[A-Za-z0-9_-]+$/.test(s);
}

/* Rate limit: a phone that taps REQUEST ACCESS repeatedly should not create a
   queue of identical cards for the Operator to wade through. Counting live
   PENDING requests is enough — approving or denying clears the way. */
export async function tooManyPending(db, table, hint, limit = 5) {
  const cutoff = new Date(Date.now() - 30 * 60000).toISOString();
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM ${table}
      WHERE status = 'PENDING' AND created_at > ? AND client_hint = ?`
  ).bind(cutoff, hint).first();
  return Number((row && row.n) || 0) >= limit;
}

/* Housekeeping done at read time rather than by a cron: anything past its
   window stops being PENDING the next time anyone looks. */
export async function expireStale(db, table) {
  await db.prepare(
    `UPDATE ${table} SET status = 'EXPIRED'
      WHERE status = 'PENDING' AND expires_at < ?`
  ).bind(nowIso()).run();
}

/* The one place that decides whether a polling phone may collect a token.
   Returns { ok, row } or { error, code }. */
export async function claimApproved(db, table, nonce) {
  if (!looksLikeNonce(nonce)) return { error: 'That request is not valid', code: 400 };
  const hash = await nonceHash(nonce);
  const row = await db.prepare(`SELECT * FROM ${table} WHERE nonce_hash = ?`).bind(hash).first();
  if (!row) return { error: 'That request is not valid', code: 404 };

  if (row.status === 'CONSUMED') {
    /* Replay: the token was already handed over once, and once is the rule. */
    return { error: 'This request was already used', code: 410 };
  }
  if (row.status === 'DENIED') return { error: 'DENIED', code: 200, denied: true };
  if (row.status === 'EXPIRED' || isExpired(row)) return { error: 'EXPIRED', code: 200, expired: true };
  if (row.status !== 'APPROVED') return { error: 'PENDING', code: 200, pending: true };
  return { ok: true, row };
}
