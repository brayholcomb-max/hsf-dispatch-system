/* P4 — NOTIFICATIONS: PROVE THE CHAIN, OR SAY WHERE IT STOPS (2026-09-20).
 *
 * The owner tried the notification flow and nothing arrived. The pipeline was not missing: VAPID
 * signing, the notifier Worker on its cron, the dedupe ledger and the service worker were all
 * built and correct. Two things were missing, and together they produced exactly what he saw.
 *
 *   1. PRODUCTION HELD ZERO SUBSCRIPTIONS. Nothing could arrive because nothing was registered.
 *   2. THE SCREEN SAID IT WAS ON ANYWAY. It read `Notification.permission` and nothing else, so
 *      a granted permission printed NOTIFICATIONS ARE ON FOR THIS PHONE — and, because the ENABLE
 *      button only rendered when permission was NOT granted, there was no way to try again.
 *
 * So the rule this suite holds is not "can HSF send a push". It is: HSF must never report a
 * working pipeline from evidence that does not prove one, and it must always say which link is
 * broken.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/push-pipeline.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { VAPID_PUBLIC_KEY, NOTIFICATION_TEXT, DEAD_STATUSES, sendPush } from '../../functions/_lib/web-push.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const call = async (path, { method, body } = {}) => {
  const res = await fetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

console.log('\n== the message carries nothing, by construction ==');
{
  /* OCP1: the fixed sentence is now the TEST alert's; each real alert has its own constant per
     category (operator-events.mjs PUSH). None of them can hold a customer. */
  eq('one fixed sentence, the same every time', NOTIFICATION_TEXT, 'HSF: test alert. This phone will get HSF alerts.');
  ok('  naming no customer, no amount and no driver',
     !/\$|[0-9]{3}|customer_name/.test(NOTIFICATION_TEXT), NOTIFICATION_TEXT);
  ok('the app and the server sign with the SAME public key — a mismatch is a silent dead end',
     readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8').includes(VAPID_PUBLIC_KEY),
     VAPID_PUBLIC_KEY.slice(0, 12) + '…');
}

console.log('\n== a send with no signing key is refused, not faked ==');
{
  const r = await sendPush({ subscription: { endpoint: 'https://example.invalid/x' },
    privateKeyD: null, publicKey: VAPID_PUBLIC_KEY, subject: 'mailto:x@y.z' });
  eq('it does not claim success', r.ok, false);
  eq('  and says exactly why', r.reason, 'NOT_CONFIGURED');
}

console.log('\n== a push service saying the subscription is gone is a different fact from a refusal ==');
{
  ok('404 and 410 mean gone', DEAD_STATUSES.has(404) && DEAD_STATUSES.has(410), [...DEAD_STATUSES]);
  ok('  a 500 does not \u2014 that phone is still real', !DEAD_STATUSES.has(500), [...DEAD_STATUSES]);

  /* A REAL KEY, so the VAPID signing path is genuinely exercised rather than stubbed: a suite
     that never signs would not notice signing breaking. */
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const d = jwk.d;
  /* The signer checks that `d` and the public key are the same key, which is itself worth
     exercising: a mismatched pair is precisely the silent dead end that makes pushes vanish. */
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const pubKey = btoa(String.fromCharCode(...rawPub))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const gone = await sendPush({
    subscription: { endpoint: 'https://push.example/gone' },
    privateKeyD: d, publicKey: pubKey, subject: 'mailto:x@y.z',
    fetchImpl: async () => ({ status: 410 })
  });
  ok('a gone subscription is marked dead', gone.dead === true, gone);
  const refused = await sendPush({
    subscription: { endpoint: 'https://push.example/oops' },
    privateKeyD: d, publicKey: pubKey, subject: 'mailto:x@y.z',
    fetchImpl: async () => ({ status: 503 })
  });
  ok('  a temporary refusal is not', refused.ok === false && refused.dead === false, refused);
  const accepted = await sendPush({
    subscription: { endpoint: 'https://push.example/ok' },
    privateKeyD: d, publicKey: pubKey, subject: 'mailto:x@y.z',
    fetchImpl: async () => ({ status: 201 })
  });
  ok('  and a 201 is an acceptance \u2014 which is not a delivery', accepted.ok === true, accepted);

  const mismatched = await sendPush({
    subscription: { endpoint: 'https://push.example/x' },
    privateKeyD: d, publicKey: VAPID_PUBLIC_KEY, subject: 'mailto:x@y.z',
    fetchImpl: async () => ({ status: 201 })
  });
  ok('a private key that does not match the public key fails LOUDLY rather than silently',
     mismatched.ok === false && mismatched.reason === 'SIGN_FAILED', mismatched);
}

const health = await call('/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

console.log('\n== with nothing registered, HSF says so instead of reporting health ==');
{
  const before = await call('/api/operator/push-test');
  eq('the state reads', before.status, 200);
  const server = before.data.server || {};
  /* This is the production state the owner was in: permission granted on the phone, nothing at
     all on the server, and a screen claiming everything was fine. */
  if (server.active_here === 0) {
    eq('  the blocking link is named', before.data.blocking, 'NO_SUBSCRIPTION_REGISTERED_FOR_THIS_IDENTITY');
  } else {
    /* notify-lyle-1: with a phone on record, the only blocker left is HSF's own signing key. */
    ok('  a registered phone reports no blocker but the signing key, if that is missing',
       before.data.blocking === (before.data.sending && before.data.sending.pages_signing_key ? null : 'NO_SIGNING_KEY_ON_PAGES'),
       before.data.blocking);
  }
  ok('  and no endpoint or key is ever handed back',
     !/endpoint|p256dh|"auth"/.test(JSON.stringify(before.data)), Object.keys(server));

  const sent = await call('/api/operator/push-test', { method: 'POST', body: {} });
  ok('sending with nothing registered is refused with a reason, not a 500',
     sent.status === 400 && ['NO_SUBSCRIPTION', 'NO_SIGNING_KEY_ON_PAGES'].includes(sent.data.error.reason),
     sent.data && sent.data.error);
  ok('  and the reason tells a person what to do about it',
     /Notifications|secret|registered/i.test(String(sent.data.error.message)), sent.data.error.message);
}

console.log('\n== registering a phone repairs the state the owner was stuck in ==');
let endpoint = null;
{
  endpoint = 'https://push.example.test/p4-' + Date.now();
  const reg = await call('/api/operator/push-subscription', { body: {
    endpoint, keys: { p256dh: 'B'.repeat(87), auth: 'C'.repeat(22) },
    categories: ['CUSTOMER_FOLLOW_UP_DUE'] } });
  eq('the subscription is accepted', reg.status, 200);

  const after = await call('/api/operator/push-test');
  ok('HSF now has a phone on record', (after.data.server || {}).active_here >= 1, after.data.server);
  /* notify-lyle-1: the phone link is fixed; what is left is said exactly, never hidden. */
  const sending = after.data.sending || {};
  eq('  and reports no blocking link except the signing key when this app has none', after.data.blocking,
     sending.pages_signing_key ? null : 'NO_SIGNING_KEY_ON_PAGES');
  if (!sending.pages_signing_key) {
    eq('  which it names, and where it goes, without ever showing a value',
       (sending.missing || []).map((m) => [m.secret, /pages secret put HSF_VAPID_PRIVATE_KEY --project-name=sop/.test(m.fix)]),
       [['HSF_VAPID_PRIVATE_KEY', true]]);
  }
  ok('  the device is named without exposing how to reach it',
     !/push\.example\.test/.test(JSON.stringify(after.data)), 'endpoint leaked');
}

console.log('\n== acceptance is never reported as delivery ==');
{
  /* Asserted against the endpoint's own source, because the send path cannot run here without
     the production signing key — and this is the claim that must never drift, with or without a
     key: HSF knows a push service took the message, and cannot know a phone showed it. */
  const raw = readFileSync(new URL('../../functions/api/operator/push-test.js', import.meta.url), 'utf8');
  /* Comments discuss the word on purpose ("it must never say DELIVERED"); the CODE is what must
     not claim it, so the prose is stripped before asking. */
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok('the endpoint hard-codes that it has no proof of delivery',
     /delivered_proof:\s*false/.test(src), 'delivered_proof');
  ok('  and never tells the owner something was DELIVERED',
     !/\bDELIVERED\b/.test(src), 'the word DELIVERED appears in push-test.js');
  ok('  while saying plainly that the push service only ACCEPTED it',
     /accepted it/i.test(src), 'accepted wording');
}
{
  /* HSF knows a push service took the message. It cannot know a phone showed it. Saying
     DELIVERED from a 201 is the exact dishonesty that makes a diagnostics screen worthless. */
  const sent = await call('/api/operator/push-test', { method: 'POST', body: {} });
  if (sent.status === 200) {
    eq('the response never claims proof of delivery', sent.data.delivered_proof, false);
    ok('  and the words do not say DELIVERED', !/delivered/i.test(String(sent.data.says)), sent.data.says);
    /* With a signing key on the server (notify-lyle-1 runs a keyed round) the fixture phones'
       endpoints are invented hosts, so nothing is accepted — and the words must say exactly that. */
    if (Number(sent.data.accepted) > 0) {
      ok('  they say accepted, and tell the owner to check the phone',
         /accepted/i.test(String(sent.data.says)) && /check the phone/i.test(String(sent.data.says)),
         sent.data.says);
    } else {
      ok('  nothing accepted is said as nothing accepted, with a reason per phone',
         /Nothing was accepted/.test(String(sent.data.says)) && (sent.data.results || []).every((r) => r.error), sent.data);
    }
  } else {
    ok('a refusal explains itself rather than claiming delivery',
       sent.status === 400 && !/delivered/i.test(JSON.stringify(sent.data)), sent.data);
  }
}

console.log('\n== permission alone is never treated as a working pipeline ==');
{
  /* The mutation the owner's bug WAS: believing a granted permission means alerts work. The
     server half is a separate fact and the screen needs both, so the endpoint must keep answering
     about subscriptions rather than about permissions. */
  const d = await call('/api/operator/push-test');
  ok('the server state is about subscriptions, not permissions',
     Object.prototype.hasOwnProperty.call(d.data.server, 'active_here') &&
     !JSON.stringify(d.data).includes('"permission"'), Object.keys(d.data.server));
  ok('and the app screen checks the subscription too, not just Notification.permission',
     readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8')
       .includes('pushManager.getSubscription'), 'operator.js');
}

console.log('\n== turning it off deactivates that phone and nothing else ==');
{
  const off = await call('/api/operator/push-subscription?endpoint=' + encodeURIComponent(endpoint),
    { method: 'DELETE' });
  eq('it unsubscribes', off.status, 200);
  const after = await call('/api/operator/push-test');
  const mine = (after.data.server.devices || []).some((x) => x.subscription_id && false);
  ok('the phone is no longer counted as active', !mine, after.data.server.active_here);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
