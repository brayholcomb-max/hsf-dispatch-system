/* DOES THE PRIVATE SIGNING KEY PAIR WITH THE PUBLIC KEY THE APP SERVES? (ops-lane-1)
 *
 *   node scripts/vapid-key-match.mjs ~/.hsf/vapid-private [https://sop-20i.pages.dev]
 *
 * Prints exactly one line, `match true` or `match false` (or `match false (reason)` when it could
 * not even compare), and NOTHING ELSE: never the private key, never the derived public key, never
 * a hash of either. Exit code 0 on a match, 1 otherwise.
 *
 * How: the private file holds the VAPID private key as the JWK `d` value (base64url, 32 bytes) —
 * the same value `HSF_VAPID_PRIVATE_KEY` carries (functions/_lib/web-push.mjs). A PEM file is
 * accepted too. The public key is derived from it locally with node:crypto and compared, in memory,
 * with the one the live Operator app serves (`VAPID_PUBLIC_KEY_B64` in /operator/operator.js),
 * which is the key every phone subscribes with. A read of a public file; nothing is written. */
import { readFileSync } from 'node:fs';
import { createECDH, createPrivateKey, timingSafeEqual } from 'node:crypto';

const file = process.argv[2];
const site = (process.argv[3] || 'https://sop-20i.pages.dev').replace(/\/$/, '');
const fail = (why) => { console.log('match false' + (why ? ' (' + why + ')' : '')); process.exit(1); };
if (!file) fail('usage: node scripts/vapid-key-match.mjs <private-key-file> [site]');

let derived;
try {
  const text = readFileSync(file, 'utf8').trim();
  if (/BEGIN [A-Z ]*PRIVATE KEY/.test(text)) {
    const jwk = createPrivateKey(text).export({ format: 'jwk' });
    if (jwk.crv !== 'P-256') fail('not a P-256 key');
    derived = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  } else {
    const d = Buffer.from(text.replace(/\s+/g, ''), 'base64url');
    if (d.length !== 32) fail('the file is not a 32-byte base64url key');
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    derived = ecdh.getPublicKey();
  }
} catch { fail('could not read the private key file'); }

let served;
try {
  const res = await fetch(site + '/operator/operator.js?x=' + Date.now(), { cache: 'no-store' });
  const src = await res.text();
  const m = /VAPID_PUBLIC_KEY_B64\s*=\s*\n?\s*'([A-Za-z0-9_-]+)'/.exec(src);
  if (!m) fail('the app does not serve a VAPID public key');
  served = Buffer.from(m[1], 'base64url');
} catch { fail('could not read the served app'); }

const same = served.length === derived.length && timingSafeEqual(served, derived);
console.log('match ' + same);
process.exit(same ? 0 : 1);
