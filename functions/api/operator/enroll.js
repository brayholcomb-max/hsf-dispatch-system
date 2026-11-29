/* /api/operator/enroll — one-time device enrollment.

   THE SECURITY MODEL, stated plainly:
     * There is no PIN (operator-no-pin-1, 5.0H.134). The old 4-digit PIN was a
       LOCAL unlock only: never sent here, never stored here, never an API
       credential. Removing it changed nothing this endpoint checks.
     * Enrolling a device through THIS endpoint requires the high-entropy admin
       secret, or an already-enrolled operator device (the bearer).
     * The server then mints a 32-byte operator device token and stores only its
       SHA-256 hash. The phone keeps the token and stays signed in.
     * Every write made from that device is attributed to BRAY or OPERATOR.
     * Any device can be revoked; the token stops working immediately.

     POST { admin_secret? , identity: BRAY|OPERATOR, label }  → { device_token }
       (the admin secret may also be supplied as the Authorization bearer)
     GET   → list enrolled devices (requires an enrolled device or the secret),
             plus this_device_id: the caller's own row (null for the secret)
     DELETE ?id=… → revoke */

import { handler, ok, badRequest, unauthorized, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { generateOperatorToken, sha256Hex, operatorAuth, safeEqual } from '../../_lib/auth.mjs';
import { secretLocked, recordSecretFail, LOCKED_MESSAGE } from '../../_lib/login-limit.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';

const IDENTITIES = ['BRAY', 'OPERATOR'];

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const secret = context.env && context.env.HSF_OPERATOR_TOKEN;
  if (!secret) return fail(503, 'NOT_CONFIGURED', 'HSF_OPERATOR_TOKEN is not set for this deployment');

  const body = (await readJson(context.request)) || {};
  /* The owner secret may arrive in the body (enrolment form) or as a bearer. */
  const bearerRaw = (context.request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  /* 5.0H.14: the owner's admin secret only. `setup_code` was a short one-time
     code minted by /api/operator/setup-code — an endpoint, a table and a habit
     that are all gone. A phone is approved from an already-connected phone, or,
     for the very first one, with the secret the owner already holds. */
  const supplied = String(body.admin_secret || bearerRaw || '').trim();

  let identity = String(body.identity || '').toUpperCase().trim();

  /* WRONG SECRETS ARE LIMITED (security-1, login-limit.mjs). A secret typed on the card is checked here:
     past the limit this network address is refused before anything is compared, the right secret included,
     and a wrong one is counted. A bearer goes through operatorAuth below, which does the same for a secret
     and never limits a phone that is already signed in (an hsfo_ device token). */
  const typed = String(body.admin_secret || '').trim();
  let authorized = false;
  if (typed) {
    if (await secretLocked(db, context.request, context.env)) return fail(429, 'TOO_MANY_TRIES', LOCKED_MESSAGE);
    authorized = safeEqual(typed, secret);
    if (!authorized) await recordSecretFail(db, context.request, context.env);
  }

  /* 5.0H.14: THE CODE LOOKUP IS GONE.

     A short one-time code used to be the normal path here. It is deleted, its
     table is dropped by migration 0022, and this branch went with it — leaving
     it in place would have meant a 500 from a missing table every time a wrong
     secret was typed, which is exactly what the tests caught.

     Two ways in remain: the owner's long secret for the very first phone, and
     an already-enrolled Operator device approving the next one. */

  if (!authorized && bearerRaw) {
    /* The owner secret as a bearer, or an already-enrolled device enrolling another one. */
    const who = await operatorAuth(context, db);
    if (who.error === 'RATE_LIMITED') return fail(429, 'TOO_MANY_TRIES', who.message);
    authorized = !who.error;
  }
  if (!authorized) {
    /* Say what is actually wrong. These three messages told the user to go and
       get a short code — one that nothing has been able to mint since 5.0H.14.
       Sending someone to fetch a thing that does not exist is worse than
       saying nothing, and the no-code scan did not catch it because I had
       exempted this file from the scan. */
    if (!supplied) {
      return unauthorized('Enter the owner secret first. It is the long secret the owner ' +
        'holds, and there is no short code.');
    }
    if (/^\d{4,8}$/.test(supplied)) {
      return unauthorized('That is too short to be the owner secret. If another Operator ' +
        'phone is already connected, ask them to approve this one instead.');
    }
    return unauthorized('That secret is not valid. If another Operator phone is already ' +
      'connected, ask them to approve this one — that is the normal way in.');
  }

  if (IDENTITIES.indexOf(identity) === -1) return badRequest('identity must be BRAY or OPERATOR');

  const token = generateOperatorToken();
  const id = newId('opd');
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO operator_devices (id, identity, label, device_token_hash, active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).bind(id, identity, body.label || 'phone', await sha256Hex(token), ts).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: identity, action: 'OPERATOR_DEVICE_ENROLL',
    entityType: 'operator_device', entityId: id,
    after: { identity, label: body.label || 'phone', via: 'ADMIN_SECRET' }
  });

  /* Returned once. Only the hash is stored. */
  return ok({ device_id: id, identity, device_token: token });
});

export const onRequestGet = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const { results = [] } = await db.prepare(
    `SELECT id, identity, label, active, created_at, last_seen_at, revoked_at
       FROM operator_devices ORDER BY created_at DESC`
  ).all();
  /* this_device_id lets a phone enrolled before it stored its own id (every PIN-era phone) learn it, so
     SIGN OUT OF THIS PHONE revokes its row instead of only forgetting the token. The caller already
     holds that row's token; nothing new is disclosed. */
  return ok({ signed_in_as: actor.identity, via: actor.via, this_device_id: actor.deviceId || null, devices: results });
});

export const onRequestDelete = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id');
  if (!id) return badRequest('id is required');
  const ts = nowIso();
  await db.prepare(`UPDATE operator_devices SET active = 0, revoked_at = ? WHERE id = ?`).bind(ts, id).run();
  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: 'OPERATOR_DEVICE_REVOKE',
    entityType: 'operator_device', entityId: id, after: { revoked_at: ts }
  });
  return ok({ device_id: id, revoked: true });
});
