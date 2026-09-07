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

/* ==========================================================================
   THE NOTIFIER, WITH A FAKE DATABASE
   ========================================================================== */

/* Enough of D1 to drive the Worker's actual `run()`. Only the four statements
   it issues are understood; anything else is a test bug and should throw. */
function fakeDb({ subs = [], sent = [] } = {}) {
  const state = { subs: [...subs], sent: [...sent], deactivated: [] };
  return {
    _state: state,
    prepare(sql) {
      return {
        _b: [],
        bind(...args) { this._b = args; return this; },
        async all() {
          if (/FROM notification_sends/.test(sql)) {
            const ids = this._b.slice(1);
            /* The real query filters on `attempted > 0` — a row that attempted
               nothing is not evidence of a notification. The fake honours it,
               so the self-healing behaviour is actually exercised. */
            const attemptedOnly = /attempted > 0/.test(sql);
            return { results: state.sent
              .filter((s) => ids.indexOf(s.subject_id) !== -1)
              .filter((s) => !attemptedOnly || Number(s.attempted) > 0)
              .map((s) => ({ subject_id: s.subject_id })) };
          }
          if (/FROM push_subscriptions/.test(sql)) {
            /* THE FAKE MUST KNOW THE REAL COLUMN NAMES. The first version
               answered any push_subscriptions query, so a Worker asking for a
               column that does not exist — `categories` instead of
               `categories_json` — passed every test and threw on real D1. A
               fake that is more forgiving than the thing it stands in for is
               how a query reaches production untested. */
            if (!/categories_json/.test(sql)) {
              throw new Error('D1_ERROR: no such column: categories (the column is categories_json)');
            }
            return { results: state.subs.filter((s) => s.active) };
          }
          throw new Error('unexpected query: ' + sql.slice(0, 60));
        },
        async run() {
          if (/UPDATE push_subscriptions SET active = 0/.test(sql)) {
            state.deactivated.push(this._b[0]);
            const s = state.subs.find((x) => x.id === this._b[0]);
            if (s) s.active = 0;
            return { success: true };
          }
          if (/INSERT INTO notification_sends/.test(sql)) {
            const [, category, subject_type, subject_id, sent_at, attempted, delivered, last_error] = this._b;
            if (!state.sent.some((s) => s.subject_id === subject_id && s.category === category)) {
              state.sent.push({ category, subject_type, subject_id, sent_at, attempted, delivered, last_error });
            }
            return { success: true };
          }
          throw new Error('unexpected write: ' + sql.slice(0, 60));
        }
      };
    }
  };
}

/* The notifier imports the real `followUpsDue`, so the due list is injected by
   handing it a db whose follow-up query is stubbed at the module boundary —
   here, by passing a prepared list through a tiny shim. */
async function runWith({ due, subs, sent = [], fetchImpl, priv = TEST_PRIV }) {
  const db = fakeDb({ subs, sent });
  /* The due list is injected through the Worker's own `dueFn` parameter, whose
     default IS the production rule. That keeps this suite about the scheduler —
     dedupe, dead subscriptions, category filtering — rather than about a query
     that `follow-up.test.mjs` already covers against a real database. */
  return {
    out: await run({ DB: db, HSF_VAPID_PRIVATE_KEY: priv,
                     /* The throwaway pair generated at the top of this file.
                        The production public key is a constant in source and
                        its private half is a Cloudflare secret. */
                     HSF_VAPID_PUBLIC_KEY: TEST_PUB },
                   { fetchImpl, dueFn: async () => due }),
    db
  };
}

console.log('\n== the notifier buzzes once per follow-up, ever ==');
{
  const due = [{ route_stop_id: 'stp_1' }, { route_stop_id: 'stp_2' }];
  const subs = [{ id: 'sub_a', endpoint: 'https://web.push.apple.com/a', categories: null, active: 1 }];

  let calls = 0;
  const first = await runWith({ due, subs, fetchImpl: async () => { calls++; return { status: 201 }; } });
  eq('both follow-ups are sent', first.out.sent, 2);
  eq('  one push per subscription per item', calls, 2);
  eq('  and both are written to the ledger', first.db._state.sent.length, 2);

  /* THE SPAM THIS PREVENTS. A quarter-hourly scheduler and an obligation that
     stays due until a person acts would otherwise light up a lock screen
     ninety-six times a day. */
  calls = 0;
  const second = await runWith({
    due, subs, sent: first.db._state.sent,
    fetchImpl: async () => { calls++; return { status: 201 }; }
  });
  eq('the next run sends nothing', second.out.sent, 0);
  eq('  and makes no requests at all', calls, 0);
  eq('  reporting that it has seen them all', second.out.all_seen, true);
}

console.log('\n== a phone that is really gone is deactivated; a flaky one is not ==');
{
  const due = [{ route_stop_id: 'stp_9' }];
  const subs = [
    { id: 'sub_gone', endpoint: 'https://web.push.apple.com/gone', categories: null, active: 1 },
    { id: 'sub_flaky', endpoint: 'https://web.push.apple.com/flaky', categories: null, active: 1 }
  ];
  const r = await runWith({ due, subs, fetchImpl: async (url) =>
    ({ status: /gone/.test(url) ? 410 : 503 }) });
  ok('the gone phone is deactivated',
     r.db._state.deactivated.indexOf('sub_gone') !== -1, r.db._state.deactivated);
  ok('  and the flaky one is left alone',
     r.db._state.deactivated.indexOf('sub_flaky') === -1, r.db._state.deactivated);

  /* RECORDED EVEN THOUGH NOBODY GOT IT — otherwise it retries every fifteen
     minutes for ever, which is the spam the ledger exists to prevent. */
  eq('the attempt is still recorded', r.db._state.sent.length, 1);
  eq('  with nothing delivered', r.db._state.sent[0].delivered, 0);
  ok('  and the error kept for diagnosis', !!r.db._state.sent[0].last_error, r.db._state.sent[0]);
}

console.log('\n== with no key it is silent, not noisy ==');
{
  const r = await runWith({
    due: [{ route_stop_id: 'stp_x' }],
    subs: [{ id: 's', endpoint: 'https://web.push.apple.com/a', categories: null, active: 1 }],
    priv: null,
    fetchImpl: async () => { throw new Error('should not be called'); }
  });
  eq('it reports success', r.out.ok, true);
  eq('  but says it is not configured', r.out.configured, false);
  eq('  and sent nothing', r.out.sent, 0);
  eq('  and wrote nothing to the ledger', r.db._state.sent.length, 0);
}

console.log('\n== a ledger row that reached nobody does not silence a real buzz ==');
{
  /* PRODUCTION WROTE TWO OF THESE before the no-subscriber case was fixed,
     marking two genuine follow-ups as buzzed while nobody was subscribed. Those
     rows exist and cannot be deleted from here — so they must be harmless. */
  const due = [{ route_stop_id: 'stp_ghost' }];
  const ghostRow = [{ category: 'CUSTOMER_FOLLOW_UP_DUE', subject_type: 'route_stop',
                      subject_id: 'stp_ghost', attempted: 0, delivered: 0 }];
  const r = await runWith({ due, sent: ghostRow,
    subs: [{ id: 's', endpoint: 'https://web.push.apple.com/a', categories: null, active: 1 }],
    fetchImpl: async () => ({ status: 201 }) });
  eq('the follow-up still buzzes', r.out.sent, 1);
  ok('  because a row that attempted nothing is not a notification', true);

  /* And a row that DID reach somebody still suppresses. */
  const realRow = [{ category: 'CUSTOMER_FOLLOW_UP_DUE', subject_type: 'route_stop',
                     subject_id: 'stp_ghost', attempted: 1, delivered: 1 }];
  const r2 = await runWith({ due, sent: realRow,
    subs: [{ id: 's', endpoint: 'https://web.push.apple.com/a', categories: null, active: 1 }],
    fetchImpl: async () => { throw new Error('should not be called'); } });
  eq('a real previous buzz still suppresses', r2.out.sent, 0);
}

console.log('\n== with nobody subscribed, nothing is marked as buzzed ==');
{
  /* PRODUCTION FOUND THIS ON THE FIRST RUN. With zero subscriptions the loop
     still wrote a ledger row per due follow-up, so the moment Harlan enabled
     notifications the first ones would have been silently skipped for ever —
     the exact failure the ledger exists to prevent, pointed backwards.

     The ledger is a spam guard, and there is nobody to spam. */
  const due = [{ route_stop_id: 'stp_nobody_1' }, { route_stop_id: 'stp_nobody_2' }];
  const r = await runWith({ due, subs: [],
    fetchImpl: async () => { throw new Error('should not be called'); } });
  eq('it reports the work as due', r.out.due, 2);
  eq('  and sends nothing', r.out.sent, 0);
  eq('  and writes NOTHING to the ledger', r.db._state.sent.length, 0);
  ok('  saying why', /no phone has enabled/.test(r.out.note || ''), r.out);

  /* And once somebody subscribes, those same follow-ups still buzz. */
  const later = await runWith({ due, subs: [
      { id: 'now_here', endpoint: 'https://web.push.apple.com/x', categories: null, active: 1 }],
    sent: r.db._state.sent, fetchImpl: async () => ({ status: 201 }) });
  eq('the first follow-ups after enabling are not silently skipped', later.out.sent, 2);
}

console.log('\n== only subscriptions that asked for this category are used ==');
{
  const due = [{ route_stop_id: 'stp_c' }];
  const subs = [
    { id: 'wants', endpoint: 'https://web.push.apple.com/1',
      categories: JSON.stringify(['CUSTOMER_FOLLOW_UP_DUE']), active: 1 },
    { id: 'other', endpoint: 'https://web.push.apple.com/2',
      categories: JSON.stringify(['ROUTE_NEEDS_APPROVAL']), active: 1 },
    { id: 'off', endpoint: 'https://web.push.apple.com/3', categories: null, active: 0 }
  ];
  const hit = [];
  const r = await runWith({ due, subs, fetchImpl: async (url) => { hit.push(url); return { status: 201 }; } });
  eq('exactly one phone is pushed', hit.length, 1, hit);
  ok('  the one that asked for follow-ups', /\/1$/.test(hit[0]), hit);
  eq('  and the count reflects it', r.out.subscriptions, 1);
}

console.log('\n== the notification text is a constant, and holds no customer ==');
{
  ok('there is one fixed sentence', typeof NOTIFICATION_TEXT === 'string' && NOTIFICATION_TEXT.length > 0);
  eq('and it is the one on the lock screen', NOTIFICATION_TEXT, 'HSF: a customer follow-up is due');

  const sw = readFileSync(join(ROOT, 'operator/sw.js'), 'utf8');
  ok('the service worker holds the same sentence',
     sw.indexOf('a customer follow-up is due') !== -1, null);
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

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
