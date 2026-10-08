/* /api/operator/device-request — a new Operator phone asks to be trusted.

   So Harlan never types the long secret: he opens the app, says which of the two
   of them he is, and Bray taps approve on a phone that is already trusted.

   UNAUTHENTICATED to create and to poll, for the same reason as the driver
   flow: the phone has no credential yet. Identifying as BRAY reveals nothing —
   no order, no route, no money, no roster. Approval is the trust step.

   The bootstrap path (the owner's admin secret) is untouched and still works
   when NO operator device exists, which is the one case where nobody can
   approve anything.

     GET  ?state=1        → whether approve-once is even possible right now
     POST { identity, nonce, device_label }  → one pending request
     GET  ?nonce=…        → poll; returns the device token exactly once */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { generateOperatorToken, sha256Hex } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { nameEnrollEnabled } from '../../_lib/name-enroll.mjs';
import {
  expiryIso, cleanLabel, clientHint, nonceHash, looksLikeNonce,
  tooManyPending, expireStale, claimApproved, REQUEST_TTL_MINUTES
} from '../../_lib/pair-requests.mjs';

const IDENTITIES = ['BRAY', 'OPERATOR'];
const LABEL = { BRAY: 'Bray Holcomb', OPERATOR: 'Lyle Ashcroft' };

async function activeOperatorCount(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n FROM operator_devices WHERE active = 1`
  ).first();
  return Number((row && row.n) || 0);
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const url = new URL(context.request.url);

  /* Lets the enrollment screen decide what to show WITHOUT leaking anything:
     a count of trusted phones, and the two fixed identities. */
  if (url.searchParams.get('state') === '1') {
    const n = await activeOperatorCount(db);
    return ok({
      enrolled_devices: n,
      can_request_approval: n > 0,
      /* OWNER DECISION 2026-10-08: tap your name and you are in (POST /api/operator/name-enroll).
         The phone shows that first screen only while this is true; false shows the old card. */
      name_enroll: nameEnrollEnabled(context.env, context.request),
      identities: IDENTITIES.map((id) => ({ identity: id, display_name: LABEL[id] })),
      note: n > 0
        ? 'Ask an already-approved phone to approve this one.'
        : 'No approved phone exists yet, so this first one needs the owner secret.'
    });
  }

  const nonce = url.searchParams.get('nonce');
  if (!nonce) return badRequest('nonce is required');

  await expireStale(db, 'operator_pair_requests');
  const claim = await claimApproved(db, 'operator_pair_requests', nonce);

  if (claim.denied) return ok({ status: 'DENIED' });
  if (claim.expired) return ok({ status: 'EXPIRED' });
  if (claim.pending) return ok({ status: 'PENDING' });
  if (!claim.ok) return fail(claim.code, 'PAIR_REQUEST', claim.error);

  const row = claim.row;
  const token = generateOperatorToken();
  const deviceId = newId('opd');
  const ts = nowIso();

  await db.prepare(
    `INSERT INTO operator_devices (id, identity, label, device_token_hash, active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).bind(deviceId, row.identity, row.device_label || 'phone', await sha256Hex(token), ts).run();

  const burn = await db.prepare(
    `UPDATE operator_pair_requests
        SET status = 'CONSUMED', consumed_at = ?, issued_device_id = ?
      WHERE id = ? AND status = 'APPROVED'`
  ).bind(ts, deviceId, row.id).run();

  if (!burn.meta || burn.meta.changes !== 1) {
    await db.prepare(`DELETE FROM operator_devices WHERE id = ?`).bind(deviceId).run();
    return fail(410, 'PAIR_REQUEST', 'This request was already used');
  }

  await audit(db, {
    actorType: 'OPERATOR', actorId: row.identity, action: 'OPERATOR_DEVICE_APPROVED',
    entityType: 'operator_device', entityId: deviceId,
    after: { identity: row.identity, approved_by: row.approved_by, via: 'DEVICE_REQUEST' }
  });

  return ok({
    status: 'APPROVED',
    device_token: token,
    device_id: deviceId,
    identity: row.identity,
    display_name: LABEL[row.identity] || row.identity
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const identity = String(body.identity || '').toUpperCase().trim();
  const nonce = String(body.nonce || '');
  if (IDENTITIES.indexOf(identity) === -1) return badRequest('Choose Bray or Harlan');
  if (!looksLikeNonce(nonce)) return badRequest('This phone could not start a request — reload and try again');

  /* With nobody trusted yet there is nobody to approve, so the honest answer is
     to send them to the recovery path rather than park a request forever. */
  if (!(await activeOperatorCount(db))) {
    return fail(409, 'NO_APPROVER',
      'No approved Operator phone exists yet. Use the owner secret on this first phone.');
  }

  await expireStale(db, 'operator_pair_requests');
  const hash = await nonceHash(nonce);

  const existing = await db.prepare(
    `SELECT * FROM operator_pair_requests WHERE nonce_hash = ?`
  ).bind(hash).first();
  if (existing) {
    return ok({
      request_id: existing.id, status: existing.status,
      identity: existing.identity, expires_at: existing.expires_at, already_requested: true
    });
  }

  const hint = clientHint(context.request);
  if (await tooManyPending(db, 'operator_pair_requests', hint, 3)) {
    return fail(429, 'TOO_MANY_REQUESTS', 'Too many requests from this phone. Approve the one already waiting.');
  }

  const id = newId('opr');
  const ts = nowIso();
  const expires = expiryIso();

  await db.prepare(
    `INSERT INTO operator_pair_requests
       (id, identity, nonce_hash, device_label, client_hint, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`
  ).bind(id, identity, hash, cleanLabel(body.device_label), hint, ts, expires).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: identity, action: 'OPERATOR_DEVICE_REQUESTED',
    entityType: 'operator_device', entityId: null,
    after: { request_id: id, identity, device_label: cleanLabel(body.device_label) }
  });

  return ok({
    request_id: id, status: 'PENDING', identity,
    display_name: LABEL[identity],
    expires_at: expires, expires_in_minutes: REQUEST_TTL_MINUTES,
    note: 'Waiting for an approved Operator phone to approve this one.'
  });
});
