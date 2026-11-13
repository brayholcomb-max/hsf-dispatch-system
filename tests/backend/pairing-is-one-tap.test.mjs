/* A PHONE PAIRS BY CHOOSING A NAME, AND NOTHING ELSE (5.0H.58, Phase 1).
 *
 * THE OWNER'S DECISION, and it is final: no Operator approvals, no enrolment
 * window, no code, no waiting, no second confirmation. A driver opens the app
 * on a phone that has never seen it, opens a dropdown, taps their name, and
 * they are on their route.
 *
 * 5.0H.57A got the SERVER there — the row is created APPROVED — and left the
 * PHONE saying the opposite. The screen still read "Waiting for approval",
 * "The Operator has to approve this phone first", and a sentence that had lost
 * half of itself: "Type your name and tap it. That is all.this phone." A
 * driver reading that has been told to wait for something that already
 * happened.
 *
 * SO THIS SUITE HOLDS TWO THINGS:
 *
 *   1. THE BANNED COPY SCAN. Every word a driver can read is checked against
 *      the vocabulary of approval. This is a scan rather than a screenshot
 *      because the failure was not that one card looked wrong — it was that
 *      the same idea was written in six places and two of them were missed.
 *
 *   2. THE FLOW ITSELF. A name list any phone can read, one POST that pairs,
 *      and the security that has to survive the convenience: nothing readable
 *      before a token exists, a revoked token dead on the spot, one phone's
 *      pairing never quietly killing another's.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE BANNED COPY SCAN
   ========================================================================== */

/* Only what a driver can actually read. Code comments are excluded — they
   describe the history, and the history is exactly what a comment is for. */
function visibleText(file) {
  const src = readFileSync(join(ROOT, file), 'utf8');
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')       // block comments
    .replace(/^\s*\/\/.*$/gm, ' ')           // line comments
    .replace(/<!--[\s\S]*?-->/g, ' ');       // HTML comments
}

const DRIVER_FACING = [
  'index.html', 'app.js', 'driver-shared.mjs', 'driver-sync.mjs',
  'driver-location.mjs', 'sop-data.js'
];

/* The vocabulary of a decision somebody else has to make. None of it is true
   of this flow any more, and each phrase is here because it was on the screen. */
const BANNED = [
  { re: /REQUEST ACCESS/i, why: 'there is no request to make' },
  { re: /waiting for approval/i, why: 'nobody is deciding' },
  { re: /NOT APPROVED/i, why: 'a phone is never refused' },
  { re: /(operator|they)\s+(has|have)\s+to\s+approve/i, why: 'no approval exists' },
  { re: /approves? this phone/i, why: 'no approval exists' },
  { re: /ask (?:the )?operator to (?:connect|approve)/i, why: 'no approval exists' },
  { re: /needs? (?:a |an )?approval/i, why: 'no approval exists' },
  { re: /\brequest (?:timed out|expired)/i, why: 'a pairing never expires' },
  { re: /THIS IS ME/, why: 'choosing the name is the whole act' },
  { re: /That is all\.\s*this phone/i, why: 'the broken sentence' },
  { re: /new code from the operator/i, why: 'there is no code' },
  { re: /\btype (?:in )?(?:a|the|your) code\b/i, why: 'there is no code' }
];

console.log('\n== no driver-visible word implies somebody has to approve them ==');
for (const file of DRIVER_FACING) {
  const text = visibleText(file);
  for (const b of BANNED) {
    const hit = text.match(b.re);
    ok('  ' + file + ' says nothing like /' + b.re.source.slice(0, 34) + '/  (' + b.why + ')',
       !hit, hit ? { found: String(hit[0]).slice(0, 80) } : undefined);
  }
}

/* ==========================================================================
   AND THE OPERATOR HAS TO BE TOLD THE SAME STORY (5.0H.63)
   ==========================================================================

   THE GAP THIS CLOSES, AND WHY IT MATTERED. Everything above walks
   DRIVER_FACING files only. The Operator app was never scanned — and that is
   exactly where the contradiction survived five passes. The Drivers screen told
   Harlan, in one paragraph:

     "open the HSF app → Settings → type their first and last name →
      THIS IS ME. That is all — the phone is paired on the spot."
     "The request appears on your TODAY screen and you approve it there."

   Settings is not where an unpaired phone starts, THIS IS ME has been banned
   copy since 5.0H.58, and the last sentence contradicts the one before it. A
   scan that only looks at one side of a two-sided workflow will keep passing
   while the other side tells people to do something that no longer exists. */
const OPERATOR_FACING = ['operator/operator.js', 'operator/index.html'];

/* The Operator's own phone IS still approved by a person, so this list is
   narrower on purpose: only phrasing that is specifically about a DRIVER. */
const BANNED_FOR_OPERATOR = [
  { re: /THIS IS ME/, why: 'choosing the name is the whole act' },
  { re: /request appears on your TODAY screen and you approve/i,
    why: 'a driver pairing never reaches TODAY' },
  { re: /approve (?:that|the|a) (?:driver|driver.s) request/i, why: 'drivers are not approved' },
  { re: /driver[^.]{0,40}\bSettings\b[^.]{0,40}(?:pair|name)/i,
    why: 'pairing is the first screen, not Settings' },
  { re: /the driver (?:asks|requests) (?:for )?access/i, why: 'nobody asks any more' }
];

console.log('\n== and the Operator is told the same story ==');
for (const file of OPERATOR_FACING) {
  const text = visibleText(file);
  for (const b of BANNED_FOR_OPERATOR) {
    const hit = text.match(b.re);
    ok('  ' + file + ' says nothing like /' + b.re.source.slice(0, 40) + '/  (' + b.why + ')',
       !hit, hit ? { found: String(hit[0]).slice(0, 90) } : undefined);
  }
}

console.log('\n== the Operator screen says what actually happens ==');
{
  const op = visibleText('operator/operator.js');
  ok('it tells Harlan there is nothing for him to do',
     /There is nothing for you to do/.test(op), null);
  /* THE COPY HAS TO MATCH WHAT THE DRIVER ACTUALLY SEES. The first version of
     this assertion looked for "PAIR THIS PHONE" — a button that does not exist.
     The card is headed WHO ARE YOU? with a PAIR YOUR PHONE pill, and the select's
     change handler calls pairAs(): choosing the name IS the act. A screenshot
     caught it; a DOM assertion would not have, because the Operator's sentence
     was internally consistent and simply described a different product. */
  ok('  and describes choosing the name as the whole act',
     /choose their own name/i.test(op) && /choosing the name pairs the phone/i.test(op), null);
  ok('  without inventing a button the driver never sees',
     !/PAIR THIS PHONE/.test(op), 'operator copy names a control that does not exist');
  ok('  and that revoking is his lever, not approving',
     /Revoke/.test(op), null);

  /* The one thing that DOES still come to him. */
  ok('an unrostered person asking to be added is still his decision',
     /ask to be added/i.test(op), null);
}

console.log('\n== the Operator trust model is untouched ==');
{
  const op = visibleText('operator/operator.js');
  /* A new Bray/Harlan handset sees every customer, every price and all the
     money. It still asks, and a person still approves. Making the driver flow
     automatic must not have loosened this. */
  ok('an Operator phone still asks and is approved',
     /asks for access and another connected Operator phone approves it/i.test(op), null);
}

console.log('\n== and the words that MUST be there, are ==');
{
  const shared = visibleText('driver-shared.mjs');
  /* driver-redesign-1 (owner-approved design D1): app.js draws the first screen; the names are the buttons. */
  const appV = visibleText('app.js');
  ok('the first question is Who are you?', /Who are you\?/.test(appV), null);
  ok('  and it says what to do: Tap your name.', /Tap your name\./.test(appV), null);
  ok('the control is the names themselves, one button each', /data-act="shared-pick-name" data-driver="/.test(appV), null);
  ok('  a missing name is a call to the owner', /Not on the list\? Call the owner/.test(appV), null);
  ok('the technical wait is described as a phone, not a person',
     /Pairing this phone/.test(shared), null);
  ok('choosing a name is what sets the phone up (a paired phone sets itself up)',
     /function rdAutoConfigure/.test(readFileSync(join(ROOT, 'app.js'), 'utf8')) &&
     /if \(!settings\.configured && rdPaired\(\)\) rdAutoConfigure\(\);/.test(readFileSync(join(ROOT, 'app.js'), 'utf8')), null);
}

console.log('\n== the header carries the paired name, and the logo goes home ==');
{
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the appbar has a name slot beside the logo', /id="appbarName"/.test(html), null);
  ok('  next to the mark', /id="appbarMark"/.test(html), null);
  ok('the name is painted from the paired identity',
     /appbarName[\s\S]{0,400}driverDisplayName\(\)/.test(app), null);
  ok('the logo is a button for a screen reader too',
     /appbarMark[\s\S]{0,900}aria-label', 'Home'/.test(app), null);

  /* THE INVARIANT THAT MATTERS MOST HERE. The app's click delegation ends
     every data-act with saveShift() and a server checkpoint. Navigation is
     not work, so the logo must never travel that path. */
  ok('the logo is NOT a data-act (it would write a checkpoint)',
     !/data-act="goto-home"[^>]*appbar-mark/.test(app) &&
     !/appbarMark[\s\S]{0,200}data-act/.test(app), null);
  ok('a delivery under way is asked about first',
     /midDeliveryStop\(\)/.test(app) && /GO TO MAIN SCREEN/.test(app), null);
  ok('  and nothing is thrown away either way',
     /RESUME on the main screen brings you back/.test(app), null);
}

/* ==========================================================================
   2. THE FLOW
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const stamp = String(Date.now()).slice(-6);
const nonce = (n) => 'qa' + stamp + n + 'x'.repeat(30);

console.log('\n== the name list any phone may read ==');
let listed = [];
{
  const r = await req('/api/driver/pair-request?names=1');
  eq('it answers without any credential', r.status, 200);
  listed = (r.data && r.data.drivers) || [];
  ok('  and names the drivers', listed.length > 0, listed.length);
  const first = listed[0] || {};
  ok('  with a name and an id, and nothing else',
     Object.keys(first).sort().join(',') === 'display_name,driver_id', Object.keys(first));
  const blob = JSON.stringify(r.data || {});
  ok('  no phone numbers', !/\(\d{3}\)|\d{3}-\d{4}/.test(blob), null);
  ok('  no addresses or customers', !/address|customer/i.test(blob), null);
  ok('  and the note no longer claims an approval is coming',
     !/approve/i.test(String((r.data || {}).note || '')), (r.data || {}).note);
  ok('  it says what actually happens instead',
     /sets that phone up/i.test(String((r.data || {}).note || '')), (r.data || {}).note);
}

const DRIVER = listed[0];

console.log('\n== choosing a name pairs the phone, with nobody else involved ==');
let token = null;
{
  const created = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: DRIVER.driver_id, nonce: nonce('a'), device_label: 'QA phone' } });
  eq('the phone is accepted', created.status, 200);
  eq('  already approved', created.data.status, 'APPROVED');
  eq('  by nobody', created.data.approved_by, 'AUTO_PAIR');

  /* THE ONE THING A DRIVER MAY BE TOLD ABOUT THE WAIT. */
  ok('  and the phone is told a phone is being set up, not that a person is deciding',
     !/approv|wait for|operator/i.test(String(created.data.note || '')), created.data.note);

  const poll = await req('/api/driver/pair-request?nonce=' + nonce('a'));
  eq('the very next poll mints the token', poll.status, 200);
  token = poll.data && poll.data.device_token;
  ok('  a real driver token', /^hsfd_/.test(String(token || '')), String(token || '').slice(0, 6));
  eq('  for the driver whose name was tapped', poll.data.driver.id, DRIVER.driver_id);

  /* And it is one-shot: the same nonce cannot mint a second credential. */
  const again = await req('/api/driver/pair-request?nonce=' + nonce('a'));
  ok('the same nonce cannot be used twice', again.status !== 200 || !again.data.device_token,
     { status: again.status });
}

console.log('\n== nothing is readable before a token exists ==');
{
  const anon = await req('/api/driver/route/current');
  eq('a route needs a token', anon.status, 401);
  const guessed = await req('/api/driver/route/current', { token: 'hsfd_' + 'a'.repeat(40) });
  eq('  and a made-up one is not a token', guessed.status, 401);
  const mine = await req('/api/driver/route/current', { token });
  ok('the paired phone is let in', mine.status === 200 || mine.status === 404, { status: mine.status });
}

console.log('\n== a second phone for the same driver does not kill the first ==');
{
  await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: DRIVER.driver_id, nonce: nonce('b'), device_label: 'QA second phone' } });
  const poll = await req('/api/driver/pair-request?nonce=' + nonce('b'));
  const second = poll.data && poll.data.device_token;
  ok('the second phone gets its own token', /^hsfd_/.test(String(second || '')), null);
  ok('  and it is a different one', second !== token, null);

  const first = await req('/api/driver/route/current', { token });
  ok('THE FIRST PHONE STILL WORKS', first.status !== 401,
     { status: first.status });

  /* The owner is told, because two live phones for one driver is worth a look
     even though neither of them is wrong. */
  const today = await req('/api/operator/today', { token: OP });
  const needs = JSON.stringify((today.data && today.data.needs_you) || []);
  ok('  and the owner is shown that this driver has two phones',
     /TWO_PHONES/.test(needs), needs.slice(0, 160));
}

console.log('\n== revoking a phone kills it immediately ==');
{
  const devices = await req('/api/operator/driver-devices', { token: OP });
  const mine = ((devices.data && devices.data.devices) || [])
    .filter((d) => d.driver_id === DRIVER.driver_id && d.active && d.label === 'QA phone');
  ok('the owner can see the phone', mine.length > 0, mine.length);

  const before = await req('/api/driver/route/current', { token });
  ok('  it works before the revoke', before.status !== 401, { status: before.status });

  const gone = await req('/api/operator/driver-devices?id=' + mine[0].id,
    { method: 'DELETE', token: OP });
  eq('the revoke is accepted', gone.status, 200);

  const after = await req('/api/driver/route/current', { token });
  eq('  and the token is dead on the next call', after.status, 401);

  /* A driver cannot revoke anybody, and an anonymous caller certainly cannot. */
  const byDriver = await req('/api/operator/driver-devices?id=' + mine[0].id,
    { method: 'DELETE', token });
  ok('a driver token cannot revoke a phone', byDriver.status === 401 || byDriver.status === 403,
     { status: byDriver.status });
  const byNobody = await req('/api/operator/driver-devices?id=' + mine[0].id, { method: 'DELETE' });
  eq('  nor an anonymous caller', byNobody.status, 401);
}

console.log('\n== a pairing never expires, so a phone left overnight still works ==');
{
  const mod = await import('../../functions/_lib/pair-requests.mjs');
  ok('the time-to-live is measured in months, not minutes',
     mod.REQUEST_TTL_MINUTES >= 180 * 24 * 60, mod.REQUEST_TTL_MINUTES);
  const created = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: DRIVER.driver_id, nonce: nonce('c'), device_label: 'QA slow phone' } });
  const expires = new Date(created.data.expires_at).getTime() - Date.now();
  ok('  and a fresh request is good for months', expires > 150 * 86400000,
     Math.round(expires / 86400000) + ' days');
}

console.log('\n== nothing about this is a queue the owner has to work ==');
{
  const pending = await req('/api/operator/pair-requests', { token: OP });
  eq('the driver approval queue answers', pending.status, 200);
  eq('  and is empty, because there is nothing to approve',
     ((pending.data && pending.data.driver_requests) || []).length, 0);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
