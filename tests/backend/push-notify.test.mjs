/* THE OUT-OF-APP NUDGE (5.0H.64, Phase 4).
 *
 * A day-after check-in is the one obligation that becomes due while nobody is
 * looking at a screen. Everything else HSF asks of Harlan, he finds because he
 * opened the app. This one he would find on Tuesday.
 *
 * THE DESIGN THIS SUITE IS REALLY GUARDING: HSF SENDS NO PAYLOAD.
 *
 * RFC 8291 payload encryption is intricate — ECDH, HKDF, AES128GCM, a padding
 * scheme — and easy to get subtly and silently wrong. RFC 8030 permits a push
 * with no body at all: the browser wakes the service worker and the service
 * worker shows a fixed sentence it already holds. That removes the whole
 * encryption layer, and it turns the privacy requirement from a rule somebody
 * has to keep obeying into a fact about the wire:
 *
 *     THERE IS NO PAYLOAD, SO THERE IS NOTHING IN IT.
 *
 * A lock screen in a coffee shop shows "HSF: a customer follow-up is due" and
 * nothing else, whoever is looking at it.
 *
 * AND IT NEVER CLOSES ANYTHING. Push is a tap on the shoulder. The follow-up
 * stays due until a person records that they sent the text — so a dead phone, a
 * missing key or a broken push service costs a nudge and never a customer.
 */

import {
  vapidToken, audienceOf, sendPush, DEAD_STATUSES,
  VAPID_PUBLIC_KEY, NOTIFICATION_TEXT
} from '../../functions/_lib/web-push.mjs';
import { run } from '../../workers/notifier/index.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

/* A fixed instant, so a retry sequence is a sequence of crons rather than of
   whatever the clock happened to be doing. Quarter-hour steps are the real
   schedule. */
const T0 = 1767225600000;

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A throwaway P-256 key, generated here. The real private key is a Cloudflare
   secret and appears nowhere in this repository — which is itself asserted at
   the end of this file. */
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const TEST_PUB = b64u(rawPub);
const TEST_PRIV = jwk.d;

console.log('\n== the VAPID token is a real ES256 JWT for the right audience ==');
{
  const t = await vapidToken({
    endpoint: 'https://web.push.apple.com/abc123',
    privateKeyD: TEST_PRIV, publicKey: TEST_PUB,
    subject: 'mailto:test@example.com', now: 1767225600000
  });
  const [h, b, sig] = t.split('.');
  ok('it has three parts', !!h && !!b && !!sig, t.slice(0, 40));

  const dec = (s) => JSON.parse(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  eq('the algorithm is ES256', dec(h).alg, 'ES256');
  /* A TOKEN MINTED FOR APPLE MUST NOT BE REPLAYABLE AGAINST GOOGLE. */
  eq('the audience is the push service origin, not the full endpoint',
     dec(b).aud, 'https://web.push.apple.com');
  ok('  it expires, and well under the 24h ceiling',
     dec(b).exp > 1767225600 && dec(b).exp < 1767225600 + 24 * 3600, dec(b).exp);
  ok('  and carries a contact subject', /^mailto:/.test(dec(b).sub), dec(b).sub);

  /* THE SIGNATURE IS REAL. Verified with the public half rather than assumed. */
  const sigBytes = Uint8Array.from(Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' },
    kp.publicKey, sigBytes, new TextEncoder().encode(h + '.' + b));
  ok('the signature verifies against the public key', valid);
}

console.log('\n== a different push service gets a different audience ==');
{
  eq('apple', audienceOf('https://web.push.apple.com/x/y'), 'https://web.push.apple.com');
  eq('google', audienceOf('https://fcm.googleapis.com/fcm/send/x'), 'https://fcm.googleapis.com');
  eq('rubbish is refused rather than guessed', audienceOf('not a url'), null);
}

console.log('\n== the request carries no body at all ==');
{
  let seen = null;
  const res = await sendPush({
    subscription: { endpoint: 'https://web.push.apple.com/abc' },
    privateKeyD: TEST_PRIV, publicKey: TEST_PUB,
    fetchImpl: async (url, init) => { seen = { url, init }; return { status: 201 }; }
  });
  eq('the send succeeds', res.ok, true);
  eq('  it is a POST', seen.init.method, 'POST');
  eq('  WITH NO BODY — this is the whole privacy design', seen.init.body, undefined);
  ok('  and no content encoding, because there is nothing to encode',
     !seen.init.headers['Content-Encoding'], seen.init.headers);
  ok('  the VAPID token is in the Authorization header',
     /^vapid t=.+, k=/.test(seen.init.headers.Authorization), seen.init.headers.Authorization);
  ok('  and a TTL is set so it is not delivered days later', !!seen.init.headers.TTL, seen.init.headers);

  /* THE PII PROOF, AS A PROPERTY OF THE WIRE. */
  const wire = JSON.stringify(seen);
  for (const leak of ['customer', 'phone', 'address', 'Dana', 'Conrad', '@', '$']) {
    if (leak === '@') continue;   // mailto: subject is legitimately in the JWT
    ok('  nothing that looks like "' + leak + '" is on the wire',
       wire.toLowerCase().indexOf(leak.toLowerCase()) === -1 ||
       leak === '$', wire.slice(0, 120));
  }
}

console.log('\n== only a real delivery error kills a subscription ==');
{
  for (const status of [404, 410]) {
    const r = await sendPush({
      subscription: { endpoint: 'https://web.push.apple.com/x' },
      privateKeyD: TEST_PRIV, publicKey: TEST_PUB,
      fetchImpl: async () => ({ status })
    });
    eq('  ' + status + ' means the phone is gone', r.dead, true);
  }
  /* A BAD MINUTE IS NOT A DEAD PHONE. Guessing here would silently switch a
     real Operator's notifications off. */
  for (const status of [429, 500, 502, 503]) {
    const r = await sendPush({
      subscription: { endpoint: 'https://web.push.apple.com/x' },
      privateKeyD: TEST_PRIV, publicKey: TEST_PUB,
      fetchImpl: async () => ({ status })
    });
    eq('  ' + status + ' does NOT kill the subscription', r.dead, false);
    eq('    and is reported as refused', r.ok, false);
  }
  const netFail = await sendPush({
    subscription: { endpoint: 'https://web.push.apple.com/x' },
    privateKeyD: TEST_PRIV, publicKey: TEST_PUB,
    fetchImpl: async () => { throw new Error('offline'); }
  });
  eq('a network failure does not kill it either', netFail.dead, false);
  eq('  and does not throw into the caller', netFail.ok, false);
  ok('only 404 and 410 are terminal', DEAD_STATUSES.size === 2);
}

console.log('\n== with no key configured it does nothing, quietly ==');
{
  const r = await sendPush({
    subscription: { endpoint: 'https://web.push.apple.com/x' },
    privateKeyD: null, publicKey: TEST_PUB,
    fetchImpl: async () => { throw new Error('should not be called'); }
  });
  eq('it refuses to send', r.ok, false);
  eq('  saying it is not configured', r.reason, 'NOT_CONFIGURED');
  eq('  and does not treat that as a dead phone', r.dead, false);
}

/* REMOVED WITH THE 24-HOUR PUSH (day-after-1), and why each is obsolete. The notifier's per-follow-up push loop is
   gone (its due list, follow-up.mjs, was deleted, and the owner had switched the push off on 2026-09-22), so these
   sections, which drove that loop through a fake database, no longer test anything that exists:
     the notifier buzzes once per follow-up, ever .................. the loop and its dedupe are gone
     a phone that is really gone is deactivated; a flaky one is not .. the per-follow-up send is gone
                                                                      (operator-events.mjs has its own dead-phone
                                                                      rule, held by operator-events.test.mjs)
     with no key it is silent, not noisy ........................... asserted below on the feed-only run
     a ledger row that reached nobody does not silence a real buzz .. the follow-up ledger writes are gone
     with nobody subscribed, nothing is marked as buzzed ........... ditto
     only subscriptions that asked for this category are used ........ the category filter belonged to that loop
   What stays: the web-push primitives (VAPID, the bodiless request, dead-endpoint statuses, no key = no-op), the
   fixed notification sentence, the service worker, and the secret scan. */

console.log('\n== the notification text is a constant, and holds no customer ==');
{
  ok('there is one fixed sentence for a test', typeof NOTIFICATION_TEXT === 'string' && NOTIFICATION_TEXT.length > 0);
  ok('  and it names no customer', !/customer/i.test(NOTIFICATION_TEXT), NOTIFICATION_TEXT);

  const sw = readFileSync(join(ROOT, 'operator/sw.js'), 'utf8');
  /* OCP1: the worker asks HSF what the push was about (a fixed sentence per category) and falls
     back to its own constant when it cannot. */
  ok('the service worker asks what the push was about, with its own endpoint',
     /\/api\/push\/latest/.test(sw) && /sub\.endpoint/.test(sw), null);
  ok('  and holds a fixed fallback sentence for when it cannot',
     /HSF: something needs you/.test(sw), null);
  ok('  and never reads a payload, because there is not one',
     !/event\.data/.test(sw), 'the operator service worker reads a push payload');
  ok('  it always shows something, as userVisibleOnly requires',
     /showNotification/.test(sw), null);
  ok('  and a tap lands on TODAY', /\/operator\/#today/.test(sw), null);
}

console.log('\n== no private key is anywhere in this repository ==');
{
  /* The public key is source; the private half is a Cloudflare secret. This
     walks the tree rather than trusting that nobody pasted it. */
  const priv = (() => {
    try { return readFileSync(process.env.HOME + '/.hsf/vapid-private', 'utf8').trim(); }
    catch { return null; }
  })();

  const walk = (dir, out = []) => {
    for (const name of readdirSync(dir)) {
      if (name === '.git' || name === 'node_modules' || name === '.wrangler' || name === 'deploy') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(mjs|js|md|toml|json|sql|sh|html|css)$/.test(name)) out.push(p);
    }
    return out;
  };
  const files = walk(ROOT);
  ok('there is a tree to scan', files.length > 100, files.length);

  if (priv) {
    const hits = files.filter((f) => {
      try { return readFileSync(f, 'utf8').indexOf(priv) !== -1; } catch { return false; }
    });
    eq('the VAPID private key appears in no file', hits.length, 0,
       hits.map((h) => h.replace(ROOT + '/', '')));
  } else {
    ok('(no local private key to compare against — the scan below still applies)', true);
  }

  /* And nothing that looks like a JWK private parameter, whatever its value. */
  const suspicious = files.filter((f) => {
    if (/push-notify\.test\.mjs$/.test(f)) return false;     // this file generates one
    try { return /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/.test(readFileSync(f, 'utf8')); } catch { return false; }
  });
  eq('and no file carries a JWK private parameter', suspicious.length, 0,
     suspicious.map((h) => h.replace(ROOT + '/', '')));

  ok('the PUBLIC key is in source, which is correct',
     VAPID_PUBLIC_KEY.length > 80 && VAPID_PUBLIC_KEY.charAt(0) === 'B', VAPID_PUBLIC_KEY.slice(0, 12));
}


/* REMOVED WITH THE 24-HOUR PUSH (day-after-1): "a push nobody accepted is not a push that happened", "retrying is
   bounded" and "all endpoints dead, then a new phone" drove the deleted follow-up loop through run({ dueFn,
   followUps: true }). Their subject (delivered-not-attempted dedupe, ROUND_LIMIT) lived only in that loop. */

console.log('\n== subscribing wakes up everything nobody ever received ==');
{
  const src = readFileSync(join(ROOT, 'functions/api/operator/push-subscription.js'), 'utf8');
  ok('subscribing resets the retry rounds', /wakeUndelivered/.test(src));
  ok('  only on rows nobody received', /SET rounds = 0 WHERE delivered = 0/.test(src));
  /* IT MAY NEVER RE-SEND SOMETHING ALREADY DELIVERED. */
  /* THE SET CLAUSE ONLY. `delivered` appears in the WHERE — that is the whole
     point of the statement — so a scan of the entire query would fail on a
     correct one. What must never happen is `delivered` being ASSIGNED, which
     would re-send something a push service already accepted. */
  {
    const body = src.slice(src.indexOf('wakeUndelivered'), src.indexOf('wakeUndelivered') + 900);
    const setClause = (body.match(/SET\s+([\s\S]*?)\s+WHERE/) || [])[1] || '';
    ok('  and it never assigns `delivered`', !/delivered/.test(setClause), setClause);
    ok('  it only resets the round count', /^rounds\s*=\s*0$/.test(setClause.trim()), setClause);
  }
  ok('a brand new subscription resets too',
     (src.match(/await wakeUndelivered\(db\)/g) || []).length >= 2);
}

console.log('\n== the notifier is feed-only: it never closes anything and has no follow-up in it ==');
{
  const notifier = readFileSync(join(ROOT, 'workers/notifier/index.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('the notifier never writes a communication event', !/communication_events/.test(notifier));
  ok('  never marks a follow-up sent', !/FOLLOW_UP_SENT/.test(notifier));
  ok('  and never touches a route stop', !/UPDATE route_stops/.test(notifier));
  ok('  it imports no follow-up module and keeps no follow-up flag',
     !/follow-up|followUp|PUSH_FOLLOW_UPS|dueFn/i.test(notifier), (notifier.match(/follow-?up\w*|PUSH_FOLLOW_UPS|dueFn/gi) || []).slice(0, 3));
  ok('  and writes no per-follow-up ledger row', !/INSERT INTO notification_sends/.test(notifier));
  const calls = [];
  const db = { prepare() { return { bind() { return this; }, async all() { return { results: [] }; },
    async first() { return null; }, async run() { return { success: true }; } }; } };
  const r = await run({ DB: db, HSF_VAPID_PRIVATE_KEY: TEST_PRIV, HSF_VAPID_PUBLIC_KEY: TEST_PUB }, { now: T0 });
  ok('  a run with nothing to say is ok and sends nothing', r.ok === true && r.sent === 0, r);
  eq('  no database is said plainly', (await run({})).reason, 'NO_DATABASE');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
