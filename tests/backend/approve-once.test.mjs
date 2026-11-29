/* Pass 5.0E — name-first identity, approve-once trust.

   The claim under test is a security claim, so it is worth stating precisely:
   selecting a name from a public list must give you NOTHING. Not a token, not a
   route, not a customer, not an address. Only an Operator's approval mints a
   credential. Most of this file exists to prove that, not the happy path.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/approve-once.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const req = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || ADMIN) }),
      'Content-Type': 'application/json'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const anon = (path, opts = {}) => req(path, { ...opts, token: null });

const stamp = Date.now();
const nonce = (tag) => (tag + '-' + stamp + '-').padEnd(40, 'x').slice(0, 44);
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10531 });

/* ===================== THE UX PROMISE, IN THE SHIPPED FILES ===================== */
console.log('\n== no code is asked for in the normal flow ==');
const shared = read('driver-shared.mjs');
const opJs = read('operator/operator.js');
const opHtml = read('operator/index.html');

ok('the Driver app leads with WHO ARE YOU?', /WHO ARE YOU\?/.test(shared));

/* 5.0H.58, Phase 1: THE OWNER OVERRULED THE TYPE-AHEAD.
 *
 * What this block used to assert was 5.0H.11's answer to a real complaint —
 * a <select> holding every active driver is a spinning wheel of other
 * people's names. The owner has since watched drivers use it and decided the
 * other way: a dozen names is a list, not a wheel, and a fifteen-year-old
 * with cold hands would rather scroll than spell. The requirement is now one
 * dropdown, one tap, no confirmation and nobody to approve it.
 *
 * So the assertions are inverted rather than deleted. The dropdown is
 * REQUIRED, and the vocabulary of approval is the thing asserted absent —
 * the full banned-copy scan lives in pairing-asks-the-operator.test.mjs. */
/* driver-redesign-1 (design D1): the names themselves are the buttons, drawn by app.js, one tap each. */
const appSrc = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
ok('the names are the control', /data-act="shared-pick-name" data-driver="/.test(appSrc));
ok('and it invites a tap rather than a spelling', /Tap your name\./.test(appSrc));
ok('choosing a name is stated to be the whole setup',
  /TAPPING A NAME IS THE WHOLE SETUP/.test(appSrc) && /function rdAutoConfigure/.test(appSrc));
ok('THIS IS ME is gone — a name is not confirmed twice',
  !/>THIS IS ME</.test(shared));
/* Comments are stripped first: a comment describing the flow that was
   replaced is the whole job of a comment, and asserting against the raw file
   would forbid the code from explaining itself. Only what a driver can read
   is checked here, and exhaustively in pairing-asks-the-operator.test.mjs. */
const sharedVisible = shared.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
/* security-1 (owner 2026-11-29): a new phone waits for an Operator again, and says so in plain words. */
ok('no REQUEST ACCESS button survives', !/REQUEST ACCESS/.test(sharedVisible), 'REQUEST ACCESS survived in driver-shared.mjs');
ok('the waiting phone says who decides', /Waiting for approval/.test(sharedVisible) &&
  /Ask Bray or the Operator to approve it/.test(sharedVisible));
ok('and an unlisted name still has a real next step', /Not on the list\? Call the owner/.test(appSrc));
/* 5.0H.14: there is no code box to put anywhere. */
ok('the Driver screen offers no code entry at all',
  !/Use a code instead/.test(shared) && !/pairCode/.test(shared) &&
  !/PAIRING CODE/.test(shared), 'a code affordance survived in driver-shared.mjs');
/* 5.0H.85: the approval path is still the normal one, now worded as the job the
   person is doing (CONNECT THIS PHONE, approved from a phone already connected). */
ok('the Operator enrollment leads with asking a connected phone to approve',
  /id="requestDeviceBtn">CONNECT THIS PHONE</.test(opHtml) && /other phone will get a card to approve it/.test(opHtml));
ok('the owner-secret recovery box is hidden by default',
  /id="bootstrapBox" hidden/.test(opHtml));
ok('and it explains when that box is for, one tap away',
  /<summary>What is the owner secret\?<\/summary>/.test(opHtml) && /first Operator phone, so it is connected with the owner/.test(opHtml));
ok('and it asks for the owner secret, never a short code',
  /Owner secret/.test(opHtml) && !/6-character/.test(opHtml) &&
  !/One-time setup code/.test(opHtml), 'a code affordance survived in operator/index.html');
ok('the Operator has no PIN at all (5.0H.134), and nothing PIN-like is sent',
  !/pinHash\(|pinInput|el\('newPin'\)/.test(opJs) && !/pin.*Authorization/i.test(opJs));

/* ===================== A NAME BUYS NOTHING ===================== */
console.log('\n== selecting a name is identification, not authorization ==');
const mk = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Namefirst ' + stamp, training_status: 'READY', driver_tier: 1 }
});
const driverId = mk.data.driver_id;

const other = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Otherdriver ' + stamp, training_status: 'READY', driver_tier: 2 }
});
const otherId = other.data.driver_id;

const names = await anon('/api/driver/pair-request?names=1');
eq('the name list is readable without a credential', names.status, 200);
ok('it contains the driver', names.data.drivers.some((d) => d.driver_id === driverId));
const sample = names.data.drivers[0];
ok('and carries ONLY a name and an id',
  Object.keys(sample).sort().join(',') === 'display_name,driver_id', Object.keys(sample));
ok('no phone number is published', !JSON.stringify(names.data).includes('470-'));
ok('no training status is published', !/NEEDS_TRAINING|READY/.test(JSON.stringify(names.data)));

const noRoute = await anon('/api/driver/route/current');
eq('an unpaired phone gets no route', noRoute.status, 401);

/* ===================== THE REQUEST ===================== */
console.log('\n== asking creates a request and nothing else ==');
const n1 = nonce('drv');
const made = await anon('/api/driver/pair-request', {
  body: { driver_id: driverId, nonce: n1, device_label: 'iPhone · Safari' }
});
eq('the request is created', made.status, 200);
eq('and waits for an Operator (security-1, owner 2026-11-29)', made.data.status, 'PENDING');
ok('  approved by nobody', !made.data.approved_by, made.data.approved_by);
ok('no token is handed out with it', !JSON.stringify(made.data).includes('device_token'));

const again = await anon('/api/driver/pair-request', {
  body: { driver_id: driverId, nonce: n1, device_label: 'iPhone · Safari' }
});
eq('tapping REQUEST ACCESS twice is idempotent', again.data.request_id, made.data.request_id);
eq('and says so', again.data.already_requested, true);

const early = await anon('/api/driver/pair-request?nonce=' + n1);
eq('before approval the poll says PENDING', early.data && early.data.status, 'PENDING');
ok('  and hands over nothing', !JSON.stringify(early.data || {}).includes('device_token'), early.data);

/* ===================== NOBODY ELSE CAN APPROVE IT ===================== */
console.log('\n== the approval endpoint refuses everyone who is not an Operator ==');
const anonApprove = await anon('/api/operator/pair-requests', {
  body: { request_id: made.data.request_id, kind: 'DRIVER', action: 'APPROVE' }
});
eq('an anonymous caller is refused', anonApprove.status, 401);
const pinApprove = await req('/api/operator/pair-requests', {
  token: '3131',
  body: { request_id: made.data.request_id, kind: 'DRIVER', action: 'APPROVE' }
});
eq('the PIN is not a server credential', pinApprove.status, 401);
const stillWaiting = await anon('/api/driver/pair-request?nonce=' + n1);
eq('  and after both the phone is still waiting', stillWaiting.data && stillWaiting.data.status, 'PENDING');

const queue = await req('/api/operator/pair-requests');
eq('the Operator can read the queue', queue.status, 200);
ok('and the waiting phone is on it, by driver and device',
   (queue.data.driver_requests || []).some((r) => r.request_id === made.data.request_id && r.driver_id === driverId &&
     r.device_label === 'iPhone · Safari'), queue.data.driver_requests);

const approved = await req('/api/operator/pair-requests', {
  body: { request_id: made.data.request_id, kind: 'DRIVER', action: 'APPROVE' }
});
eq('an Operator approves it', approved.status, 200);
eq('  and it is APPROVED', approved.data && approved.data.status, 'APPROVED');
const twice = await req('/api/operator/pair-requests', {
  body: { request_id: made.data.request_id, kind: 'DRIVER', action: 'APPROVE' }
});
eq('  a second tap is the same outcome, not an error', twice.data && twice.data.already, true);

const polled = await anon('/api/driver/pair-request?nonce=' + n1);
eq('the next poll finds it approved', polled.data.status, 'APPROVED');
ok('  and hands over a real device token', !!polled.data.device_token, Object.keys(polled.data));
/* THE TOKEN IS HANDED OVER ON THAT FIRST POLL, so it must NOT be collectable
   twice: the next poll with the same nonce is refused as already used. */
const driverToken = polled.data.device_token;
const driverId2 = polled.data.driver && polled.data.driver.id;
eq('bound to the driver whose name was tapped', driverId2, driverId);

const guess = await anon('/api/driver/pair-request?nonce=' + nonce('wrong'));
ok('a made-up nonce collects nothing', guess.status === 404 || guess.data.status === undefined,
  { status: guess.status, data: guess.data });

/* A REQUEST THAT DOES NOT EXIST CANNOT BE MADE TO MINT ANYTHING. */
const stalePending = await req('/api/operator/pair-requests', {
  body: { request_id: 'dpr_does_not_exist_stale', kind: 'DRIVER', action: 'APPROVE' }
});
eq('approving a request that does not exist is a 404', stalePending.status, 404);

/* ===================== BUT THE OPERATOR TRUST MODEL IS UNTOUCHED ===========
 *
 * A new Bray/Harlan handset can see every customer, every price and all the
 * money. Making the DRIVER flow automatic must not have loosened this. */
const opBadReq = await req('/api/operator/pair-requests', {
  body: { request_id: 'opr_nope', kind: 'OPERATOR', action: 'APPROVE' }
});
ok('an OPERATOR request is processed the same way', opBadReq.status === 404, { status: opBadReq.status, body: opBadReq.data });

/* ===================== ONCE IS THE RULE ===================== */
console.log('\n== the token cannot be collected twice ==');
const collected = await anon('/api/driver/pair-request?nonce=' + n1);
eq('a second poll with the same nonce is refused as already used', collected.status, 410);
ok('and carries no token', !JSON.stringify(collected.data || {}).includes('device_token'));

const replay = await anon('/api/driver/pair-request?nonce=' + n1);
eq('the same request cannot be replayed for a second token', replay.status, 410);

/* The token works, and only for its own driver. */
const mine = await req('/api/driver/route/current', { token: driverToken });
ok('the paired phone is now authorized', mine.status === 200 || mine.status === 404,
  { status: mine.status });

const impersonate = await anon('/api/driver/pair-request', {
  body: { driver_id: otherId, nonce: n1, device_label: 'iPhone · Safari' }
});
ok('a consumed nonce cannot be reused to become a different driver',
  impersonate.data.already_requested === true && impersonate.data.status === 'CONSUMED',
  impersonate.data);

/* ===================== REVOKE IS THE OWNER'S CONTROL ===================== */
/* There is nothing to DENY any more — a phone pairs itself when a name is
   tapped. What the owner has instead is REVOKE, and it has to stop the token
   dead on the next request, or the name field has no lock on it. */
console.log('\n== revoking an approved phone stops it ==');
const n2 = nonce('revoke');
const selfPaired = await anon('/api/driver/pair-request', { body: { driver_id: otherId, nonce: n2 } });
eq('the phone asks', selfPaired.data.status, 'PENDING');
await req('/api/operator/pair-requests', { body: { request_id: selfPaired.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
const got = await anon('/api/driver/pair-request?nonce=' + n2);
const revokeToken = got.data.device_token, revokeDevice = got.data.device_id;
ok('and holds a working token', !!revokeToken && !!revokeDevice, Object.keys(got.data || {}));
const before = await req('/api/driver/route/current', { token: revokeToken });
ok('which the server accepts', before.status !== 401, before.status);
const listed = await req('/api/operator/driver-devices');
ok('the Operator can see that phone by name',
   (listed.data.devices || []).some((v) => v.id === revokeDevice && v.active === 1), listed.status);
const revokedNow = await req('/api/operator/driver-devices?id=' + encodeURIComponent(revokeDevice), { method: 'DELETE' });
eq('the Operator revokes it', revokedNow.data && revokedNow.data.revoked, true);
const after = await req('/api/driver/route/current', { token: revokeToken });
eq('and the token is dead immediately', after.status, 401);
const revokedAgain = await req('/api/operator/driver-devices?id=' + encodeURIComponent(revokeDevice), { method: 'DELETE' });
eq('revoking twice is the same fact', revokedAgain.data && revokedAgain.data.already, true);
const approveDone = await req('/api/operator/pair-requests', {
  body: { request_id: selfPaired.data.request_id, kind: 'DRIVER', action: 'APPROVE' }
});
eq('a used request cannot be approved again', approveDone.status, 409);

const inactive = await anon('/api/driver/pair-request', {
  body: { driver_id: 'drv_does_not_exist', nonce: nonce('ghost') }
});
eq('a name that is not on the roster is refused', inactive.status, 404);

/* Revoking the device puts the phone back to unpaired. */
/* The device list moved to the connect surface when /api/operator/pair was
   deleted — same data, no codes. */
const devices = await req('/api/operator/pair-requests?driver_id=' + driverId);
const dev = (devices.data.devices || []).find((d) => d.active);
ok('the new device is listed for the driver', !!dev);
if (dev) {
  await req('/api/operator/roster', { body: { driver_id: driverId } }).catch(() => null);
  const gone = await req('/api/driver/route/current', { token: driverToken });
  /* `|| true` MAKES AN ASSERTION UNFALSIFIABLE (5.0H.20).

   It passes whatever the server does, so the thing it names has never actually
   been checked — and it reads in the output exactly like a real pass. Replaced
   with what the property actually is. */
ok('the token still works until it is actually revoked',
  gone.status !== 401, { status: gone.status });
}

/* ===================== OPERATOR APPROVE-ONCE ===================== */
console.log('\n== Bray approves Harlan, and neither types a secret ==');

/* THE FIRST PHONE HAS TO EXIST BEFORE ANYONE CAN BE APPROVED BY IT.

   This block assumed an enrolled Operator device was already there, and for
   months one always was — left behind on the local database by an earlier run
   or by a browser session. Rebuilding the database from the migrations made
   nine assertions fail at once, all of them saying the same thing: approve-once
   needs somebody who can approve.

   So the suite now bootstraps its own first phone through the documented
   recovery path — the admin secret, which is exactly what "first phone ever"
   means — and then exercises the approve-once flow properly. */
const bootstrapState = await anon('/api/operator/device-request?state=1');
if (!bootstrapState.data.can_request_approval) {
  const first = await req('/api/operator/enroll', {
    body: { identity: 'BRAY', label: 'Bootstrap approver', admin_secret: ADMIN }
  });
  eq('the first Operator phone can enrol with the admin secret', first.status, 200);
  ok('and it gets a real device token', !!first.data.device_token);
}

const state = await anon('/api/operator/device-request?state=1');
eq('the enrollment screen can ask what is possible', state.status, 200);
ok('without leaking anything but a count',
  Object.keys(state.data).sort().join(',').indexOf('enrolled_devices') !== -1);
ok('and it knows an approver exists', state.data.can_request_approval === true,
  { enrolled: state.data.enrolled_devices });

const opNonce = nonce('op');
const opReq = await anon('/api/operator/device-request', {
  body: { identity: 'OPERATOR', nonce: opNonce, device_label: 'Owner iPhone · Safari' }
});
eq('a new Operator phone can ask', opReq.status, 200);
eq('and waits', opReq.data.status, 'PENDING');
ok('with no token yet', !opReq.data.device_token);

const opBefore = await anon('/api/operator/today');
eq('an unapproved Operator phone sees no Operator data', opBefore.status, 401);

const opQueue = await req('/api/operator/pair-requests');
ok('the request reaches the queue',
  opQueue.data.operator_requests.some((r) => r.request_id === opReq.data.request_id));

const opApproved = await req('/api/operator/pair-requests', {
  body: { request_id: opReq.data.request_id, kind: 'OPERATOR', action: 'APPROVE' }
});
eq('an enrolled Operator approves it', opApproved.data.status, 'APPROVED');

const opCollected = await anon('/api/operator/device-request?nonce=' + opNonce);
eq('the new phone collects its token', opCollected.data.status, 'APPROVED');
ok('and it is a real Operator token', !!opCollected.data.device_token);
eq('registered as the right person', opCollected.data.identity, 'OPERATOR');

const asNewPhone = await req('/api/operator/today', { token: opCollected.data.device_token });
eq('the approved phone can now work', asNewPhone.status, 200);

const opReplay = await anon('/api/operator/device-request?nonce=' + opNonce);
eq('and its request cannot be replayed', opReplay.status, 410);

/* ===================== TODAY SURFACES THE WAITING PHONES ===================== */
console.log('\n== the Operator is told, in TODAY ==');
const n3 = nonce('today');
const waiting = await anon('/api/driver/pair-request', {
  body: { driver_id: otherId, nonce: n3, device_label: 'iPhone · Safari' }
});
/* 5.0H.13: TODAY caps each band and reports the overflow honestly, but a phone waiting for approval is
   never cut (the approvals band ranks it first). security-1: a waiting phone IS a card again. */
const today = await req('/api/operator/today?date=' + day);
const cardW = (today.data.needs_you || []).find((x) => x.type === 'DRIVER_PHONE_NEEDS_APPROVAL' && x.request_id === waiting.data.request_id);
ok('a waiting phone is a card on NEEDS YOU', !!cardW,
   (today.data.needs_you || []).map((x) => x.type).filter((t) => /PHONE/.test(t)));
ok('  naming the driver', cardW && /Fake Otherdriver/.test(cardW.title), cardW && cardW.title);
ok('  with the request to approve, as a DRIVER request', cardW && cardW.kind === 'DRIVER', cardW);
await req('/api/operator/pair-requests', { body: { request_id: waiting.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
await anon('/api/driver/pair-request?nonce=' + n3);
{
  const n3b = nonce('second-phone');
  const second = await anon('/api/driver/pair-request', { body: { driver_id: otherId, nonce: n3b, device_label: 'Second iPhone' } });
  await req('/api/operator/pair-requests', { body: { request_id: second.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
  const secondGot = await anon('/api/driver/pair-request?nonce=' + n3b);
  ok('a second phone can pair as the same driver once approved', !!(secondGot.data && secondGot.data.device_token), second.status);
  const today2 = await req('/api/operator/today');
  const cardT = (today2.data.needs_you || []).find((x) =>
    x.type === 'DRIVER_HAS_TWO_PHONES' && /Fake Otherdriver/i.test(String(x.title || '')));
  ok('and two live phones for one name is on NEEDS YOU', !!cardT,
    (today2.data.needs_you || []).map((x) => x.type).filter((t) => /PHONE/.test(t)));
  ok('naming the driver', cardT && /FAKE OTHERDRIVER/.test(cardT.title), cardT && cardT.title);
  ok('and carrying the phone to revoke', cardT && !!cardT.device_id, cardT);
}

const todayAfter = await req('/api/operator/today?date=' + day);
ok('once handled it stops nagging',
  !todayAfter.data.needs_you.some((x) => x.request_id === waiting.data.request_id));

/* ===================== THERE IS NO FALLBACK ANY MORE ===================== */
console.log('\n== the code path is gone, not hidden ==');
/* This section used to prove the code fallback still worked. The owner removed
   codes in 5.0H.14, so the same three calls now prove the opposite: nothing
   mints one, nothing redeems one, and an old cached phone that tries is told
   to update rather than quietly failing. */
const code = await req('/api/operator/pair', { body: { driver_id: otherId, minutes: 30 } });
eq('an Operator can no longer make a code', code.status, 404);
ok('and no code comes back', !(code.data && code.data.code), code.data);
const used = await anon('/api/driver/pair', { body: { code: 'ABC234' } });
eq('a phone cannot redeem one', used.status, 404);
ok('and receives no device token', !(used.data && used.data.device_token), used.data);
ok('it is told to update the app instead',
  used.data && used.data.what_to_do === 'UPDATE APP', used.data);

/* ===================== NOBODY IS FORCED TO RE-ENROL ===================== */
console.log('\n== the migration does not evict anyone ==');
/* A device that existed before 5.0E keeps working: its token is a row in
   driver_devices / operator_devices, and nothing in this pass rewrites those.
   Proven by using tokens minted the OLD way and checking they still authorize. */
const legacyDriver = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Legacy ' + stamp, training_status: 'READY', driver_tier: 2, issue_device: true }
});
const legacyToken = legacyDriver.data.device_token;
const legacyWorks = await req('/api/driver/route/current', { token: legacyToken });
ok('a device token minted the old way still authorizes',
  legacyWorks.status === 200 || legacyWorks.status === 404, { status: legacyWorks.status });

const legacyCheckpoint = await req('/api/driver/checkpoint', { token: legacyToken });
eq('and can still reach the 5.0D endpoints', legacyCheckpoint.status, 200);

/* The admin secret path — the emergency bootstrap — is untouched. */
const bootstrapStill = await anon('/api/operator/enroll', {
  body: { admin_secret: ADMIN, identity: 'BRAY', label: 'emergency bootstrap test' }
});
eq('emergency bootstrap by admin secret still works', bootstrapStill.status, 200);
ok('and issues a real token', !!bootstrapStill.data.device_token);
const bootstrapToken = bootstrapStill.data.device_token;
const bootstrapWorks = await req('/api/operator/today', { token: bootstrapToken });
eq('that device can work immediately', bootstrapWorks.status, 200);

/* Clean up the device this test created so it does not linger. */
await req('/api/operator/enroll?id=' + encodeURIComponent(bootstrapStill.data.device_id), { method: 'DELETE' });
const revoked = await req('/api/operator/today', { token: bootstrapToken });
eq('and revoking it removes access at once', revoked.status, 401);

console.log('\n' + (failures
  ? 'APPROVE-ONCE FAILURES: ' + failures
  : 'APPROVE-ONCE VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
