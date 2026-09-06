/* /api/operator/pair-requests — the approve/deny queue.

   This is the trust step for both flows. It requires an enrolled Operator
   device (or, for bootstrap, the admin secret) — a name, a nonce, or a PIN
   gets you nowhere near it.

     GET  → phones waiting, driver and operator, newest first
     POST { request_id, kind: DRIVER|OPERATOR, action: APPROVE|DENY } */

import { handler, ok, badRequest, notFound, fail, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, audit } from '../../_lib/db.mjs';
import { expireStale, isExpired } from '../../_lib/pair-requests.mjs';

const minutesAgo = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
const IDENTITY_LABEL = { BRAY: 'Bray Holcomb', OPERATOR: 'Harlan Ashcroft' };

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  /* WHICH PHONES ARE CONNECTED (5.0H.14, Gate 3).

     This listing used to live on GET /api/operator/pair, alongside the code
     minting. Deleting the codes took the device list with it, which would have
     left the Operator unable to see or revoke a connected phone — so it moves
     here, to the surface that now owns connecting a phone. Same data, no
     codes. */
  const url = new URL(context.request.url);
  const forDriver = url.searchParams.get('driver_id');
  if (forDriver) {
    const { results: devices = [] } = await db.prepare(
      `SELECT id, driver_id, label, active, created_at, last_seen_at
         FROM driver_devices WHERE driver_id = ?
        ORDER BY active DESC, created_at DESC`
    ).bind(forDriver).all();
    return ok({
      driver_id: forDriver,
      devices,
      connected: devices.filter((d) => d.active).length,
      note: 'A phone gets here by asking and being approved. There is no code.'
    });
  }

  await expireStale(db, 'driver_pair_requests');
  await expireStale(db, 'operator_pair_requests');

  const { results: driverReqs = [] } = await db.prepare(
    `SELECT r.*, d.display_name,
            (SELECT COUNT(*) FROM driver_devices dv
              WHERE dv.driver_id = r.driver_id AND dv.active = 1) AS already_paired
       FROM driver_pair_requests r
       JOIN drivers d ON d.id = r.driver_id
      WHERE r.status = 'PENDING'
      ORDER BY r.created_at DESC`
  ).all();

  const { results: opReqs = [] } = await db.prepare(
    `SELECT * FROM operator_pair_requests WHERE status = 'PENDING' ORDER BY created_at DESC`
  ).all();

  return ok({
    driver_requests: driverReqs.map((r) => ({
      request_id: r.id, kind: 'DRIVER',
      driver_id: r.driver_id, driver_name: r.display_name,
      device_label: r.device_label, created_at: r.created_at,
      age_minutes: minutesAgo(r.created_at), expires_at: r.expires_at,
      /* Worth surfacing: this driver already has a working phone, so an extra
         approval means a second device, not a replacement. */
      already_has_a_phone: Number(r.already_paired) > 0
    })),
    operator_requests: opReqs.map((r) => ({
      request_id: r.id, kind: 'OPERATOR',
      identity: r.identity, display_name: IDENTITY_LABEL[r.identity] || r.identity,
      device_label: r.device_label, created_at: r.created_at,
      age_minutes: minutesAgo(r.created_at), expires_at: r.expires_at
    })),
    pending_count: driverReqs.length + opReqs.length
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const requestId = String(body.request_id || '').trim();
  /* The default is OPERATOR because that is the only kind this endpoint still
     acts on. It used to default to DRIVER, from when a driver's phone was the
     common case. */
  const kind = String(body.kind || 'OPERATOR').toUpperCase();
  const action = String(body.action || '').toUpperCase();
  if (!requestId) return badRequest('request_id is required');
  if (['DRIVER', 'OPERATOR'].indexOf(kind) === -1) return badRequest('kind must be DRIVER or OPERATOR');
  if (['APPROVE', 'DENY'].indexOf(action) === -1) return badRequest('action must be APPROVE or DENY');

  /* A DRIVER IS NEVER APPROVED ANY MORE (5.0H.63).
   *
   * Since 5.0H.58 a rostered driver pairs by choosing their own name: the
   * server writes the row already APPROVED, by AUTO_PAIR, and the phone's first
   * poll collects the credential. Nobody taps anything.
   *
   * This path survived that change and was still live. It matters for two
   * reasons, and neither is cosmetic:
   *
   *   It is a CREDENTIAL-MINTING path. A PENDING driver row moved to APPROVED
   *   here can be claimed for a real device token. Since nothing creates
   *   PENDING driver rows any more, the only rows it could act on are
   *   historical ones — a request somebody abandoned weeks ago, approved now by
   *   a stray tap or a replayed call, handing a token to a phone whose owner
   *   has long since moved on.
   *
   *   And it kept the old workflow alive in the Operator's head. The Drivers
   *   screen still told Harlan the request would appear on TODAY for him to
   *   approve. Two stories about how pairing works is worse than either one.
   *
   * So DRIVER requests are refused here, which is also the deliberate handling
   * of any stale PENDING row: it can no longer become APPROVED, so it can no
   * longer mint anything. The compatibility path is the one the driver already
   * has — open HSF and choose your name. OPERATOR approval is untouched: a new
   * Harlan or Bray phone is a different trust model and still needs a person. */
  if (kind === 'DRIVER') {
    return fail(409, 'DRIVER_PAIRING_IS_AUTOMATIC',
      'Drivers do not need approving. Ask them to open HSF and choose their name — ' +
      'the phone pairs itself. You can revoke it from the Drivers screen at any time.');
  }

  const table = kind === 'DRIVER' ? 'driver_pair_requests' : 'operator_pair_requests';
  const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(requestId).first();
  if (!row) return notFound('No such request');

  /* Already handled. A second tap on APPROVE is reported as the same outcome
     rather than an error — two people looking at the same queue is normal. */
  if (row.status === 'APPROVED' && action === 'APPROVE') {
    return ok({ request_id: requestId, status: 'APPROVED', already: true, approved_by: row.approved_by });
  }
  if (row.status === 'DENIED' && action === 'DENY') {
    return ok({ request_id: requestId, status: 'DENIED', already: true });
  }
  if (row.status === 'CONSUMED') {
    return fail(409, 'ALREADY_USED', 'That phone has already been set up.');
  }
  if (row.status !== 'PENDING') {
    return fail(409, 'NOT_PENDING', 'That request is no longer waiting (' + row.status + ').');
  }
  if (isExpired(row)) {
    await db.prepare(`UPDATE ${table} SET status = 'EXPIRED' WHERE id = ?`).bind(requestId).run();
    return fail(410, 'EXPIRED', 'That pairing is finished. Ask them to choose their name ' +
      'again on the phone.');
  }

  const ts = nowIso();

  if (action === 'DENY') {
    await db.prepare(
      `UPDATE ${table} SET status = 'DENIED', denied_at = ?, denied_by = ? WHERE id = ? AND status = 'PENDING'`
    ).bind(ts, actor.identity, requestId).run();
    await audit(db, {
      actorType: 'OPERATOR', actorId: actor.identity, action: kind + '_PAIR_DENIED',
      entityType: 'pair_request', entityId: requestId, after: { denied_by: actor.identity }
    });
    return ok({ request_id: requestId, status: 'DENIED' });
  }

  /* Approving a second phone as YOURSELF is allowed, but the caller has to say
     so explicitly — otherwise a stray tap could quietly hand your own identity
     to another handset. */
  if (kind === 'OPERATOR' && row.identity === actor.identity && !body.confirm_self) {
    return fail(409, 'CONFIRM_SELF',
      'This would approve a second phone as ' + (IDENTITY_LABEL[row.identity] || row.identity) +
      ' — the identity you are signed in as. Confirm if that is what you want.');
  }

  /* Guarded so two simultaneous taps produce one approval. */
  const res = await db.prepare(
    `UPDATE ${table} SET status = 'APPROVED', approved_at = ?, approved_by = ?
      WHERE id = ? AND status = 'PENDING'`
  ).bind(ts, actor.identity, requestId).run();
  if (!res.meta || res.meta.changes !== 1) {
    const now = await db.prepare(`SELECT status, approved_by FROM ${table} WHERE id = ?`).bind(requestId).first();
    return ok({ request_id: requestId, status: (now && now.status) || 'UNKNOWN', already: true });
  }

  await audit(db, {
    actorType: 'OPERATOR', actorId: actor.identity, action: kind + '_PAIR_APPROVED',
    entityType: 'pair_request', entityId: requestId,
    after: { approved_by: actor.identity, subject: kind === 'DRIVER' ? row.driver_id : row.identity }
  });

  return ok({
    request_id: requestId, status: 'APPROVED', approved_by: actor.identity,
    note: 'That phone will finish setting itself up within a few seconds.'
  });
});
