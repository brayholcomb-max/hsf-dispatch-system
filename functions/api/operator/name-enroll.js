/* POST /api/operator/name-enroll { identity: BRAY | OPERATOR, label? }: ONE TAP ON A NAME ENROLS THIS PHONE.

   OWNER DECISION 2026-10-08 (see functions/_lib/name-enroll.mjs): the first screen of an Operator phone
   is "Who's using this phone?" with two big buttons, BRAY and LYLE. Tapping one mints the same
   operator device token the owner-secret enroll mints (operator_devices row, only the SHA-256 hash is
   stored) for that identity, with no owner secret and no approval, and the phone stays signed in.

   UNAUTHENTICATED by necessity (the phone has no credential yet), which is the accepted risk.
   What it will not do:
     * POST only. Every other method answers 405 and nothing else.
     * It never lists or returns anything that exists: no device, no token but the one it just minted
       for the caller, no count. (Whether it is switched on is read from device-request?state=1.)
     * 10 tries an hour per network address, then 429.
     * HSF_OPERATOR_NAME_ENROLL=OFF: answers exactly as an unknown path does (404).
   Audited as OPERATOR_PAIRED_BY_NAME with the device id and label, never the token. */

import { handler, ok, badRequest, fail, readJson, requireDb } from '../../_lib/http.mjs';
import { generateOperatorToken, sha256Hex } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { cleanLabel } from '../../_lib/pair-requests.mjs';
import { nameEnrollEnabled, overLimit } from '../../_lib/name-enroll.mjs';
import { onRequest as unknownRoute } from '../[[catchall]].js';

const IDENTITIES = ['BRAY', 'OPERATOR'];
const LABEL = { BRAY: 'Bray Holcomb', OPERATOR: 'Lyle Ashcroft' };

async function enrol(context) {
  if (!nameEnrollEnabled(context.env, context.request)) return unknownRoute(context);
  const db = requireDb(context.env);

  if (await overLimit(db, context.request)) {
    return fail(429, 'TOO_MANY_TRIES', 'Too many tries from this network. Wait an hour.');
  }

  const body = await readJson(context.request);
  if (body === null || typeof body !== 'object') return badRequest('Body is not valid JSON');
  const identity = String(body.identity || '').toUpperCase().trim();
  if (IDENTITIES.indexOf(identity) === -1) return badRequest('Tap BRAY or LYLE');

  const token = generateOperatorToken();
  const id = newId('opd');
  const label = cleanLabel(body.label);
  await db.prepare(
    `INSERT INTO operator_devices (id, identity, label, device_token_hash, active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).bind(id, identity, label, await sha256Hex(token), nowIso()).run();

  await audit(db, {
    actorType: 'OPERATOR', actorId: identity, action: 'OPERATOR_PAIRED_BY_NAME',
    entityType: 'operator_device', entityId: id,
    after: { identity, label, via: 'NAME_PICK' }
  });

  /* Returned once. Only the hash is stored. */
  return ok({ device_id: id, identity, display_name: LABEL[identity], device_token: token });
}

/* Anything but POST is refused the same way, and says nothing about what exists. */
export const onRequest = handler(async (context) => {
  if (context.request.method === 'POST') return enrol(context);
  if (!nameEnrollEnabled(context.env, context.request)) return unknownRoute(context);
  return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST only' } }), {
    status: 405,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Allow: 'POST' }
  });
});
