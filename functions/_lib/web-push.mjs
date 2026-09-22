/* SENDING AN OPERATOR NOTIFICATION (5.0H.64).

   THE DESIGN DECISION THAT MAKES THIS SMALL AND SAFE: HSF SENDS NO PAYLOAD.

   Web Push normally carries an encrypted body, and RFC 8291 encryption is a
   genuinely intricate business — ECDH against the subscriber's key, HKDF to
   derive a content key and nonce, AES128GCM with a padding scheme, all of it
   easy to get subtly and silently wrong. Getting it wrong badly is worse than
   not having notifications at all.

   RFC 8030 permits a push message with NO BODY. The browser wakes the service
   worker, the service worker shows a fixed sentence it already holds, and the
   Operator taps it to open TODAY. That removes the entire encryption layer, and
   it makes the privacy requirement structural rather than a rule somebody has
   to keep obeying:

     THERE IS NO PAYLOAD, SO THERE IS NOTHING IN IT.

   No customer name, no phone number, no address, no amount, no review, no
   driver name — not because a reviewer checked, but because the field does not
   exist. A lock screen in a coffee shop shows "HSF: a customer follow-up is
   due" and nothing else, whoever is looking at it.

   What remains is a VAPID JWT, which is ES256 over a small JSON object, and
   Web Crypto in a Worker does that natively. */

const b64url = (bytes) => {
  let s = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64urlDecode = (str) => {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

/* The audience is the push service's own origin — a token minted for Apple's
   service must not be replayable against Google's. */
export function audienceOf(endpoint) {
  try { const u = new URL(endpoint); return u.origin; } catch { return null; }
}

/* THE VAPID TOKEN. Twelve hours is the usual ceiling; this uses well under it
   so a clock a few minutes out cannot produce a token that is already expired. */
export async function vapidToken({ endpoint, privateKeyD, publicKey, subject, now = Date.now() }) {
  const aud = audienceOf(endpoint);
  if (!aud) throw new Error('endpoint is not a URL');
  if (!privateKeyD) throw new Error('no VAPID private key');

  const header = enc({ typ: 'JWT', alg: 'ES256' });
  const body = enc({
    aud,
    exp: Math.floor(now / 1000) + 6 * 3600,
    sub: subject || 'mailto:highschool.firewood@gmail.com'
  });
  const signingInput = header + '.' + body;

  /* The private key arrives as the JWK `d` parameter — the only part that is
     secret. `x` and `y` are recovered from the public key, which is not. */
  const pub = b64urlDecode(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('public key is not an uncompressed P-256 point');
  const jwk = {
    kty: 'EC', crv: 'P-256', ext: false,
    d: privateKeyD,
    x: b64url(pub.slice(1, 33)),
    y: b64url(pub.slice(33, 65))
  };
  const key = await crypto.subtle.importKey('jwk', jwk,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
    key, new TextEncoder().encode(signingInput));
  return signingInput + '.' + b64url(sig);
}

/* Codes that mean this subscription is gone for good. Anything else — a 500, a
   429, a timeout — is the push service having a bad minute, and a phone must
   never be unsubscribed for that. Guessing here would silently switch a real
   Operator's notifications off. */
export const DEAD_STATUSES = new Set([404, 410]);

/* Send one bodiless notification. Returns what happened rather than throwing,
   because a failed notification must never break the obligation it was about. */
export async function sendPush({ subscription, privateKeyD, publicKey, subject,
                                 ttlSeconds = 3600, fetchImpl = fetch, now = Date.now() }) {
  const endpoint = subscription && subscription.endpoint;
  if (!endpoint) return { ok: false, dead: false, reason: 'NO_ENDPOINT' };
  if (!privateKeyD || !publicKey) {
    return { ok: false, dead: false, reason: 'NOT_CONFIGURED' };
  }

  let jwt;
  try {
    jwt = await vapidToken({ endpoint, privateKeyD, publicKey, subject, now });
  } catch (e) {
    return { ok: false, dead: false, reason: 'SIGN_FAILED', error: String(e.message || e) };
  }

  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        /* No Content-Encoding and no body: this is the bodiless form. */
        TTL: String(ttlSeconds),
        Urgency: 'normal',
        Authorization: 'vapid t=' + jwt + ', k=' + publicKey
      }
    });
  } catch (e) {
    return { ok: false, dead: false, reason: 'NETWORK', error: String(e.message || e) };
  }

  if (res.status >= 200 && res.status < 300) {
    return { ok: true, dead: false, status: res.status };
  }
  return {
    ok: false,
    /* ONLY A REAL DELIVERY ERROR DEACTIVATES A PHONE. */
    dead: DEAD_STATUSES.has(res.status),
    status: res.status,
    reason: DEAD_STATUSES.has(res.status) ? 'GONE' : 'REFUSED'
  };
}

/* The public key is not a secret and lives in source so the client can use it
   without a round trip. The private half is a Cloudflare secret and appears
   nowhere in this repository. */
export const VAPID_PUBLIC_KEY =
  'BKe2kySdYS2JGKnwh0gk6PgzzIqib5NsYgfdOlv7jP6h_Iq5p66CxSzIAFO_N_MaceVQtHFS37GiWrrsw_jmzjU';

/* What a TEST push says (the P4 SEND A TEST button). Deliberately a constant, so no code path can
   put a customer into it. Real alerts (OCP1) each have their own fixed sentence, chosen by category
   in operator-events.mjs — also constants, never a customer. */
export const NOTIFICATION_TEXT = 'HSF: test alert. This phone will get HSF alerts.';
