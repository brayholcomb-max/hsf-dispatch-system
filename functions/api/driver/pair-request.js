/* /api/driver/pair-request — "WHO ARE YOU?" without handing out codes.

   UNAUTHENTICATED by necessity: the phone has no credential yet. That is
   precisely why picking a name buys nothing on its own: since security-1 the
   request waits PENDING until an Operator approves it.

   What an unapproved caller can learn here: whether their own request has been
   approved. Not a customer, not an address, not a route, not another driver's
   anything. The Operator's approval is the only thing that mints a credential.

     GET    ?names=1              → active drivers' SHORT names (first name + last initial) and
                                    opaque ids, for the picker
     POST   { driver_id, nonce, device_label }  → create ONE pending request
     GET    ?nonce=…              → poll; returns the device token exactly once */

import { handler, ok, badRequest, notFound, fail, readJson, requireDb, limitsApply } from '../../_lib/http.mjs';
import { generateDeviceToken, sha256Hex } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import {
  expiryIso, cleanLabel, clientHint, nonceHash, looksLikeNonce,
  tooManyPending, expireStale, claimApproved, REQUEST_TTL_MINUTES, driverQueueFull, unlistedFlood
} from '../../_lib/pair-requests.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { DRIVES_SQL_BARE, drives } from '../../_lib/roles.mjs';
import { publicNames } from '../../_lib/public-driver-name.mjs';

/* The short label THIS driver has on the public list. It has to be worked out against the same roster the
   list uses, because a collision ("Warrick C." twice) lengthens the label. The POST answers with it too, so an
   anonymous caller never learns a surname by picking an id. */
async function publicNameOf(db, driver) {
  const { results = [] } = await db.prepare(
    `SELECT id, display_name FROM drivers
      WHERE active = 1 AND ${DRIVES_SQL_BARE} ORDER BY display_name, id`
  ).all();
  const shortNames = publicNames(results.map((d) => d.display_name));
  const at = results.findIndex((d) => d.id === driver.id);
  return at >= 0 ? shortNames[at] : publicNames([driver.display_name])[0];
}

export const onRequestGet = handler(async (context) => {
  const db = requireDb(context.env);
  const url = new URL(context.request.url);

  /* --- the name picker ---
     SHORT NAMES ONLY (livefix-2). This list is readable by anyone on the internet, and the people on it
     are high school students. So it carries a first name and a last initial ("Warrick C."), the opaque
     driver id the picker pairs with, and nothing else: no surname, no phone number, no training status,
     no tier, no device state, no inactive driver. The Operator sees full names on its own screens, and
     a phone that has paired is told its own driver's name by the poll below. */
  if (url.searchParams.get('names') === '1') {
    /* Delivery drivers only. A splitter has no route to receive, so listing
       them here would invite a request nobody can approve. */
    const { results = [] } = await db.prepare(
      `SELECT id, display_name FROM drivers
        WHERE active = 1 AND ${DRIVES_SQL_BARE} ORDER BY display_name, id`
    ).all();
    const shortNames = publicNames(results.map((d) => d.display_name));
    const drivers = results
      .map((d, i) => ({ driver_id: d.id, display_name: shortNames[i] }))
      .sort((a, b) => a.display_name.localeCompare(b.display_name));
    return ok({
      drivers,
      note: 'Choosing a name asks the Operator to approve this phone as that driver. Nothing ' +
        'is shown on the phone until they do. The Operator sees every paired phone on their ' +
        'Drivers list and can revoke any of them with one tap.'
    });
  }

  /* --- the polling phone --- */
  const nonce = url.searchParams.get('nonce');
  if (!nonce) return badRequest('nonce is required');

  await expireStale(db, 'driver_pair_requests');
  const claim = await claimApproved(db, 'driver_pair_requests', nonce);

  if (claim.denied) return ok({ status: 'DENIED' });
  if (claim.expired) return ok({ status: 'EXPIRED' });
  if (claim.pending) return ok({ status: 'PENDING' });
  if (!claim.ok) return fail(claim.code, 'PAIR_REQUEST', claim.error);

  const row = claim.row;
  /* A ROW THE ONE-TAP ERA APPROVED BY ITSELF IS NOT AN APPROVAL (security-1). Production held three AUTO_PAIR rows
     that no phone ever collected (Sep 6, Oct 2, Nov 5). Only an Operator's APPROVE counts now, so such a row lapses
     here and mints nothing; that phone's driver chooses their name again and is approved like anyone else. */
  if (row.approved_by === 'AUTO_PAIR') {
    await db.prepare(`UPDATE driver_pair_requests SET status = 'EXPIRED' WHERE id = ? AND status = 'APPROVED'`)
      .bind(row.id).run();
    return ok({ status: 'EXPIRED' });
  }
  const driver = await db.prepare(
    `SELECT id, display_name, training_status FROM drivers WHERE id = ? AND active = 1`
  ).bind(row.driver_id).first();
  if (!driver) return notFound('That driver is no longer active');

  /* Approved: mint the credential now, and burn the request in the same breath
     so a second poll cannot produce a second token. */
  const token = generateDeviceToken();
  const deviceId = newId('dev');
  const ts = nowIso();

  await db.prepare(
    `INSERT INTO driver_devices (id, driver_id, device_token_hash, label, active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).bind(deviceId, driver.id, await sha256Hex(token), row.device_label || 'phone', ts).run();

  const burn = await db.prepare(
    `UPDATE driver_pair_requests
        SET status = 'CONSUMED', consumed_at = ?, issued_device_id = ?
      WHERE id = ? AND status = 'APPROVED'`
  ).bind(ts, deviceId, row.id).run();

  /* If the row was not still APPROVED, another poll beat us to it: undo the
     device rather than leave two credentials behind one approval. */
  if (!burn.meta || burn.meta.changes !== 1) {
    await db.prepare(`DELETE FROM driver_devices WHERE id = ?`).bind(deviceId).run();
    return fail(410, 'PAIR_REQUEST', 'This request was already used');
  }

  await audit(db, {
    actorType: 'DRIVER', actorId: driver.id, action: 'DRIVER_DEVICE_APPROVED',
    entityType: 'driver', entityId: driver.id,
    after: { device_id: deviceId, approved_by: row.approved_by, via: 'PAIR_REQUEST' }
  });

  return ok({
    status: 'APPROVED',
    device_token: token,
    device_id: deviceId,
    driver: { id: driver.id, name: driver.display_name, training_status: driver.training_status }
  });
});

export const onRequestPost = handler(async (context) => {
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const driverId = String(body.driver_id || '').trim();
  const nonce = String(body.nonce || '');

  /* "MY NAME IS NOT ON THE LIST" (5.0H.11, Gate 4).

     The typed-name screen can now reach a person who genuinely is not on the
     roster — a new hire on their first Saturday. The old dropdown could not
     express that at all, so the answer was "call the Operator", which is not
     an answer at 7am.

     This creates ONE Operator task carrying the typed name and the device
     label. It creates no driver, mints no credential, and returns nothing the
     caller did not already know. The Operator decides whether it becomes a new
     roster entry, an existing driver's new phone, or a denial. */
  const unlisted = String(body.unlisted_name || '').trim();
  if (!driverId && unlisted) {
    if (unlisted.length < 2 || unlisted.length > 80) {
      return badRequest('Type your first and last name');
    }
    const label = cleanLabel(body.device_label) || 'phone';
    const hint = clientHint(context.request);

    /* BOUNDED (5.0H.12, finding C).

       5.0H.11 returned before ever reaching the rate limit the normal branch
       uses, and de-duplicated on the exact string `name|label`. So "Sam Smith",
       "sam  smith" and "Sam Smyth" were three separate obligations, and a new
       device label made a fourth — an unauthenticated endpoint that could fill
       the Operator's queue.

       Two bounds, neither of which grants anything:

         1. the same per-phone limit the normal branch uses, so one client
            cannot open an unlimited number of requests;
         2. a FOLDED identity key — case, punctuation and repeated spaces
            removed — so ordinary typing variants collapse to one obligation
            while two genuinely different people stay separate.

       Note what is deliberately NOT done: nothing here tells the caller
       whether the name matched anything, whether an obligation already
       existed, or anything about the roster beyond the safe name list the GET
       already publishes. The answer is the same either way. */
    if (await tooManyPending(db, 'driver_pair_requests', hint) ||
        (limitsApply(context.env, context.request) &&
         await unlistedFlood(db, context.request.headers.get('CF-Connecting-IP') || ''))) {
      return ok({
        status: 'ASKED_TO_BE_ADDED',
        note: 'The Operator has been told. Nothing is set up until they say so.'
      });
    }

    const identityKey = unlisted.toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

    await db.prepare(
      `INSERT INTO operator_obligations
         (id, type, entity_type, entity_id, urgency, summary, detail, created_at)
       SELECT ?, 'DRIVER_NOT_ON_ROSTER', 'driver_request', ?, 'NORMAL', ?, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM operator_obligations
           WHERE type = 'DRIVER_NOT_ON_ROSTER' AND entity_type = 'driver_request'
             AND entity_id = ? AND completed_at IS NULL)`
    ).bind(
      newId('obl'), identityKey,
      'Someone typed "' + unlisted + '" on a new phone and is not on the Driver list',
      JSON.stringify({ typed_name: unlisted, device_label: label, client_hint: hint,
        asked_at: nowIso() }),
      nowIso(), identityKey
    ).run();

    await audit(db, {
      actorType: 'DRIVER', actorId: null, action: 'DRIVER_NOT_ON_ROSTER_ASKED',
      entityType: 'driver_request', entityId: identityKey,
      after: { typed_name: unlisted, device_label: label }
    });

    return ok({
      status: 'ASKED_TO_BE_ADDED',
      note: 'The Operator has been told. Nothing is set up until they say so.'
    });
  }

  if (!driverId) return badRequest('Type your name and tap it first');
  if (!looksLikeNonce(nonce)) return badRequest('This phone could not start a request — reload and try again');

  const driver = await db.prepare(
    `SELECT id, display_name, role FROM drivers WHERE id = ? AND active = 1`
  ).bind(driverId).first();
  if (!driver) return notFound('That name is not on the active roster');
  if (!drives(driver)) {
    return badRequest('That person is not set up as a delivery driver. Ask the Operator.');
  }

  await expireStale(db, 'driver_pair_requests');
  const hash = await nonceHash(nonce);

  /* Idempotent: the same phone tapping its name twice gets the same row back,
     not a second pairing. */
  const existing = await db.prepare(
    `SELECT * FROM driver_pair_requests WHERE nonce_hash = ?`
  ).bind(hash).first();
  if (existing) {
    return ok({
      request_id: existing.id,
      status: existing.status,
      driver_name: await publicNameOf(db, driver),
      expires_at: existing.expires_at,
      already_requested: true
    });
  }

  const hint = clientHint(context.request);
  const limited = limitsApply(context.env, context.request);
  if (limited && await tooManyPending(db, 'driver_pair_requests', hint)) {
    return fail(429, 'TOO_MANY_REQUESTS',
      'This phone has tried to pair too many times in a row. Wait a few minutes and tap your name again.');
  }

  /* PICKING A NAME ASKS; AN OPERATOR APPROVES (security-1, owner 2026-11-29).
   *
   * From 5.0H.58 this row was written already APPROVED, by AUTO_PAIR, so the phone's first poll collected
   * a driver token. The link is public, so anyone could pick any name and read that driver's route: the
   * customers' names, phone numbers and addresses. The owner's decision: a new phone shows as pending in
   * the Operator view (driver name, device, time) and gets nothing until an Operator approves it.
   *
   * So the row is PENDING. The mint path is unchanged: claimApproved still refuses PENDING, and only an
   * Operator's APPROVE on /api/operator/pair-requests moves the row to APPROVED. Until then the poll
   * answers { status: 'PENDING' } and nothing else. Phones already paired keep their tokens.
   *
   * THE OPERATOR HEARS ABOUT IT through the alerts HSF already has: the request is a card on TODAY
   * (DRIVER_PHONE_NEEDS_APPROVAL) and a push (DRIVER_PHONE_APPROVAL, operator-events.mjs). */
  if (limited && await driverQueueFull(db)) {
    return fail(429, 'TOO_MANY_REQUESTS',
      'Too many phones are waiting to be approved right now. Ask the Operator to answer them, then tap your name again.');
  }

  const id = newId('dpr');
  const ts = nowIso();
  const expires = expiryIso();

  await db.prepare(
    `INSERT INTO driver_pair_requests
       (id, driver_id, nonce_hash, device_label, client_hint, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`
  ).bind(id, driver.id, hash, cleanLabel(body.device_label), hint, ts, expires).run();

  await audit(db, {
    actorType: 'DRIVER', actorId: driver.id, action: 'DRIVER_PAIR_REQUESTED',
    entityType: 'driver', entityId: driver.id,
    after: { request_id: id, device_label: cleanLabel(body.device_label) }
  });

  /* Raise the alert now rather than on the next TODAY load or heartbeat. Never blocks the answer. */
  eventsInBackground(context, db);

  return ok({
    request_id: id,
    status: 'PENDING',
    driver_name: await publicNameOf(db, driver),
    expires_at: expires,
    note: 'Waiting for the Operator to approve this phone.'
  });
});
