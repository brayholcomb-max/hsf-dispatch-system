/* OPERATOR NAME ENROLLMENT: the switch and the rate limit (owner-review-train-3, Operator 5.0H.117).

   OWNER DECISION (Bray, 2026-10-08 evening): "Hey, I select my name, and then I'm in... me and the operator
   having passwords is a little bit obsessive." He was told the risk once (anyone with the link can pick
   a name; the Operator holds customer data and money) and his call stands.

   So a phone becomes Bray's or Lyle's by ONE TAP on a name, with no owner secret and no approval, and
   it stays signed in. What is kept: the token is still a 32-byte secret stored only as a hash; every
   phone is listed in MORE and any one can be revoked; every enrolment is audited
   (OPERATOR_PAIRED_BY_NAME); the endpoint is POST only and rate limited per network address (10 an
   hour); and the old owner-secret / approve-from-another-phone enrolment still works for scripts.

   THE SWITCH. env HSF_OPERATOR_NAME_ENROLL: ONLY the word ON turns it on. Unset, or anything else, is OFF,
   and then the endpoint answers exactly as an unknown path does and the app shows the enrolment card
   (approve from a phone already signed in, or the owner secret).

   CLOSED BY DEFAULT (security-1, owner 2026-11-29). Until then unset meant ON, so production handed a
   full Operator token (every customer, every price, all the money) to anyone who posted a name. The owner
   asked for that hole to be closed. A demo or preview world may still set ON; production never does. A local test run (HSF_TEST_CONTROLS) may ask per
   request with X-HSF-Test-Name-Enroll: ON | OFF; production has no such control. */

import { sha256Hex } from './auth.mjs';
import { nowIso } from './db.mjs';
import { testControlsEnabled } from './http.mjs';

export const TRY_LIMIT = 10;
export const TRY_WINDOW_MINUTES = 60;
export const TRY_ENTITY = 'operator_name_enroll_try';

export function nameEnrollEnabled(env, request) {
  if (request && testControlsEnabled(env)) {
    const asked = String(request.headers.get('X-HSF-Test-Name-Enroll') || '').trim().toUpperCase();
    if (asked === 'ON') return true;
    if (asked === 'OFF') return false;
  }
  return String((env && env.HSF_OPERATOR_NAME_ENROLL) || '').trim().toUpperCase() === 'ON';
}

/* Keyed on the network address alone (a user agent can be changed on every try). No address at all, as
   in a local test, is one shared bucket. Only a hash is stored, never the address. */
async function ipHash(request) {
  const ip = (request && request.headers.get('CF-Connecting-IP')) || '';
  return sha256Hex('hsf-operator-name-enroll-ip:' + ip);
}

/* Counts this attempt and says whether the address is over the limit. Every POST counts, a refused
   one included, so guessing at the endpoint is limited the same as using it. The rows are audit_log
   rows of their own kind, so there is no new table to migrate. */
export async function overLimit(db, request) {
  const hint = await ipHash(request);
  const cutoff = new Date(Date.now() - TRY_WINDOW_MINUTES * 60000).toISOString();
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = ? AND entity_id = ? AND created_at > ?`
  ).bind(TRY_ENTITY, hint, cutoff).first();
  const over = Number((row && row.n) || 0) >= TRY_LIMIT;
  if (!over) {
    await db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, created_at)
       VALUES (?, 'SYSTEM', NULL, 'OPERATOR_NAME_ENROLL_TRY', ?, ?, ?)`
    ).bind('aud_ne_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), TRY_ENTITY, hint, nowIso()).run();
    await db.prepare(`DELETE FROM audit_log WHERE entity_type = ? AND created_at < ?`)
      .bind(TRY_ENTITY, new Date(Date.now() - 24 * 3600000).toISOString()).run();
  }
  return over;
}
