/* Pairing — the rules both flows share.

     SINCE security-1 (owner, 2026-11-29) THEY ARE THE SAME SHAPE AGAIN.
     A DRIVER picks their own name from the roster and the phone ASKS: the row
     is written PENDING and the phone collects no credential until an Operator
     approves that exact request on TODAY. (From 5.0H.58 to security-1 the row
     was written already APPROVED by AUTO_PAIR, which let anyone with the link
     pair as any driver and read that driver's customers.)

     AN OPERATOR phone, a new handset for Bray or the operator, asks and waits
     for somebody already trusted to approve it, as it always has.

   What both still share is the part below: how a nonce is hashed, when a
   request is stale, and how a credential is minted from an approved row. Those
   are written once because the failure mode of duplicating them is that one
   copy quietly forgets a check. */

import { sha256Hex } from './auth.mjs';
import { nowIso } from './db.mjs';

/* Long enough that guessing is not a strategy, short enough to type nowhere —
   the phone generates it, keeps it, and never shows it to anyone. */
/* A REQUEST WAITS UNTIL SOMEBODY ANSWERS IT (5.0H.57A).
 *
 * This was thirty minutes, on the reasoning that a driver who asked half an
 * hour ago is probably standing somewhere else and should ask again. On the
 * first real Saturday that reasoning cost the day: a driver tapped REQUEST
 * ACCESS on a Friday night, the owner was relaying between the driver and the
 * person doing the approving, and the request expired before anybody saw it.
 * The pending list then showed nothing — an expired request is filtered out —
 * so the only trace was a row in the database, and the driver's phone had
 * already thrown away the nonce it would have needed to finish.
 *
 * Nothing about a pairing request needs a clock. It names one driver, it can
 * only be approved by an Operator, the approval still hands a token to the
 * phone that asked and no other, and a request that was a mistake is one tap
 * to deny. What a timeout bought was a second round of "tap it again, and this
 * time I'll be quick" — which is the owner doing the software's job.
 *
 * So a request now waits until it is approved or denied. `expires_at` is kept
 * as a column and as a far-future stamp rather than NULL, because every reader
 * compares it as a date and a year is long enough to mean "never" without
 * teaching a single comparison to handle a missing value. */
export const REQUEST_TTL_MINUTES = 365 * 24 * 60;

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
/* security-1: "MY NAME IS NOT ON THE LIST" writes an Operator obligation, not a pair request, so the per-phone
   count (tooManyPending) never saw it and an address could post names without end. Bounded two ways, and the
   caller is told the same thing either way: three open asks per address a day, twenty open in all. */
export const UNLISTED_PER_ADDRESS = 3;
export const UNLISTED_OPEN_LIMIT = 20;
export async function unlistedFlood(db, ip) {
  const open = await db.prepare(
    `SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DRIVER_NOT_ON_ROSTER' AND completed_at IS NULL`
  ).first().catch(() => null);
  if (Number(open && open.n) >= UNLISTED_OPEN_LIMIT) return true;
  if (!ip) return false;
  const since = new Date(Date.now() - 86400000).toISOString();
  const mine = await db.prepare(
    `SELECT COUNT(*) AS n FROM operator_obligations
      WHERE type = 'DRIVER_NOT_ON_ROSTER' AND created_at > ?
        AND substr(json_extract(detail, '$.client_hint'), 1, ?) = ?`
  ).bind(since, String(ip).length + 1, String(ip) + '|').first().catch(() => null);
  return Number(mine && mine.n) >= UNLISTED_PER_ADDRESS;
}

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
/* A BURST OF PHONES THAT NEVER FINISHED, not a count of phones that did.
 *
 * This counted PENDING rows, which was right while a row waited for an
 * Operator. Driver rows are now created already approved, so PENDING would
 * count nothing — and the first rewrite counted every row in the window by
 * creation time instead. That refused the fourth phone to pair from the same
 * network in half an hour with a message about "the one already waiting",
 * which no longer exists. Several identical iPhones on the barn's Wi-Fi share
 * a client hint; the fourth kid would have been turned away on a Saturday
 * morning for no reason.
 *
 * A CONSUMED row is a phone that finished. It stops counting the moment it
 * does, which is seconds — so an honest burst of kids pairing still passes,
 * and what is limited is what was always meant to be: rows that pile up
 * without ever collecting a token. */
export async function tooManyPending(db, table, hint, limit = 5) {
  const cutoff = new Date(Date.now() - 30 * 60000).toISOString();
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM ${table}
      WHERE created_at > ? AND client_hint = ? AND status != 'CONSUMED'`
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
  /* A DRIVER REQUEST WAITS A WEEK, NOT A YEAR (security-1, 2026-11-29). Driver phones need an Operator's
     approval again, so a PENDING driver row is a live credential waiting to be granted. One that nobody
     answered in a week is not a driver standing in the barn; it is a stale row (every PENDING row left from
     before the one-tap era is months old), and approving it by a stray tap would hand a token to a phone
     nobody is watching. The driver taps their name again and a fresh request appears. */
  if (table === 'driver_pair_requests') {
    await db.prepare(
      `UPDATE driver_pair_requests SET status = 'EXPIRED'
        WHERE status = 'PENDING' AND created_at < ?`
    ).bind(new Date(Date.now() - DRIVER_REQUEST_DAYS * 86400000).toISOString()).run();
  }
}

/* How long a driver's pairing request waits for an Operator before it lapses. */
export const DRIVER_REQUEST_DAYS = 7;

/* A CEILING ON THE WHOLE QUEUE (security-1). tooManyPending is per phone (network address + browser), and a
   stranger can change the browser string on every try. However many phones ask, the Operator's queue holds at
   most this many waiting driver requests; past it a new request is refused until some are answered. */
export const DRIVER_QUEUE_LIMIT = 20;
export async function driverQueueFull(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM driver_pair_requests WHERE status = 'PENDING'`
  ).first();
  return Number((row && row.n) || 0) >= DRIVER_QUEUE_LIMIT;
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
