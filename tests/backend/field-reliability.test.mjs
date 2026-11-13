/* Pass 5.0F — boot reliability, customer communications, roles, fail-soft.

   The headline item is the owner's iPhone bug: the installed app sometimes
   opened to nothing, and toggling Safari to Desktop and back was the only way
   through. That is a startup-path problem, so most of the static gates below
   are about the startup path specifically: what renders first, what is allowed
   to block it, and what happens when something throws.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/field-reliability.test.mjs */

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
const anon = (p, o = {}) => req(p, { ...o, token: null });

const stamp = Date.now();
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10535 });

/* Prose assertions match against a whitespace-normalised copy. Source comments
   and rendered strings wrap across lines and across JS string concatenation, so
   matching raw text asserts the line breaks rather than the meaning. */
const flat = (t) => t.replace(/\s+/g, ' ').replace(/' \+ '/g, '').replace(/'\s*\+\s*'/g, '');

const appJs = read('app.js');
const sw = read('service-worker.js');
const precache = read('precache-manifest.js');
const shared = read('driver-shared.mjs');
const sync = read('driver-sync.mjs');
const opJs = read('operator/operator.js');
const indexHtml = read('index.html');

const appFlat = flat(appJs);
const sharedFlat = flat(shared);
const syncFlat = flat(sync);

/* BEFORE ORDER, PRESENCE (5.0H.19).

   `src.indexOf(a) < src.indexOf(b)` is TRUE when `a` is missing, because
   indexOf returns -1. Every assertion of that shape in this project therefore
   passed when the thing it was checking for had been deleted — greener the more
   was removed. This asserts both tokens exist first, then their order. */
function orderedIn(src, first, second) {
  const a = src.indexOf(first), b = src.indexOf(second);
  return { ok: a !== -1 && b !== -1 && a < b, a, b,
    missing: a === -1 ? first : (b === -1 ? second : null) };
}


/* ===================== P0: THE BOOT PATH ===================== */
console.log('\n== the shell renders before anything on the network ==');
ok('render() runs before any network work in init',
  /try \{\s*checkPkgRev\(\);[\s\S]{0,400}render\(\);[\s\S]{0,200}\} catch/.test(appJs));
ok('and network work is explicitly second', /STEP 2 — everything else is best effort/.test(appJs));
ok('a boot throw renders a recovery screen, not a blank page',
  /function renderBootFailure/.test(appJs) && /The app did not start/.test(appFlat));
ok('the recovery screen keeps route and progress',
  /Your route and your progress are still saved on this phone/.test(appFlat));
ok('a script that fails before first paint is still caught',
  /addEventListener\('error'[\s\S]{0,200}renderBootFailure/.test(appJs));
ok('REPAIR clears code caches but not the driver’s data',
  /without touching the driver's route, progress, settings or pairing/.test(appFlat));
ok('and repair can never hang', /setTimeout\(done, 4000\)/.test(appJs));

console.log('\n== one cache generation, so files can never mismatch ==');
ok('the service worker no longer rewrites code mid-generation',
  /code is served STRICTLY from one cache generation/.test(flat(sw)));
ok('the shell is not refreshed underneath its own scripts',
  /Deliberately NOT refreshed in the background/.test(sw));
ok('and the reason is recorded where the next person will look',
  /blank screen/.test(flat(sw)) && /Desktop/.test(sw));
ok('/api/ and /operator/ are still bypassed before any respondWith',
  /indexOf\('\/api\/'\) === 0 \|\| url\.pathname\.indexOf\('\/operator\/'\) === 0\) return;/.test(sw));

console.log('\n== OFFLINE READY proves a cold boot, not just photos ==');
for (const f of ['./index.html', './app.js', './sop-data.js', './pricing.js', './styles.css',
                 './driver-shared.mjs', './driver-sync.mjs', './event-queue.mjs', './precache-manifest.js']) {
  ok('  offline check covers ' + f, precache.includes("url: '" + f + "'"));
}
ok('every critical file is also precached',
  (precache.match(/HSF_CRITICAL[\s\S]*$/)[0].match(/url: '\.\/[^']+'/g) || [])
    .every((m) => precache.includes(m.replace("url: ", ""))));

console.log('\n== the shell is actually cacheable (the real iPhone bug) ==');
const manifest = JSON.parse(read('manifest.webmanifest'));
eq('start_url is the canonical URL, not the one the host redirects',
  manifest.start_url, './');
ok('the shell is cached deliberately, not via cache.add',
  /function cacheShell/.test(sw));
ok('and the redirect problem is written down where it will be read',
  /refuses to store a redirected response/.test(flat(sw)) && /308-redirects/.test(flat(sw)));
ok('it is stored under BOTH keys the app can ask for',
  /cache\.put\('\.\/'/.test(sw) && /cache\.put\('\.\/index\.html'/.test(sw));
ok('a navigation accepts either key',
  /caches\.match\('\.\/', \{ ignoreSearch: true \}\)/.test(sw));
ok('a missing shell repairs itself for next time',
  /repair the cache so the next cold open works offline/.test(flat(sw)));
ok('OFFLINE READY treats the two keys as one page',
  /either cached key satisfies both/.test(flat(appJs)));

console.log('\n== the boot guard runs before every other script ==');
ok('index.html installs a guard before the first app script',
  orderedIn(indexHtml, '__hsfBootOk', 'precache-manifest.js').ok);
ok('it catches a throw during script evaluation',
  /addEventListener\('error'/.test(indexHtml));
ok('and an unhandled rejection', /unhandledrejection/.test(indexHtml));
ok('it stands down once the app draws', /__hsfBootOk\(\)/.test(appJs));
ok('it never touches the driver’s saved data',
  /Nothing in it touches the driver's saved route, progress or pairing/.test(flat(indexHtml)));

console.log('\n== nothing on the network is unbounded ==');
ok('the shared module bounds every fetch', /function timedFetch/.test(shared));
ok('and says why', /leaves a request pending forever/.test(sharedFlat));
ok('no raw fetch survives in the shared module', !/await fetch\(/.test(shared));
ok('the route check aborts on a deadline', /controller\.signal/.test(sync) && /clearTimeout\(deadline\)/.test(sync));

console.log('\n== nothing in boot depends on viewport or desktop mode ==');
ok('no width-based branch in the boot path',
  !/innerWidth|matchMedia\('\(min-width/.test(appJs.slice(0, appJs.indexOf('function init()') + 3000)));
ok('display-mode is READ for diagnostics only, never branched on for behavior',
  (appJs.match(/display-mode: standalone/g) || []).length <= 2);
ok('the app never suggests Request Desktop Website', !/Request Desktop/i.test(appJs + indexHtml));

console.log('\n== boot diagnostics exist and carry no customer data ==');
ok('there is a BOOT DIAGNOSTICS screen', /Screens\.bootdiag/.test(appJs));
ok('reachable from About', /goto-bootdiag/.test(appJs));
ok('with a copy button', /copy-bootdiag/.test(appJs));
ok('it reports the things that actually matter',
  ['Cache version', 'Opened from', 'Offline worker', 'Last startup error', 'Phone storage']
    .every((k) => appJs.includes(k)));
ok('and states it holds no customer information',
  /There is no customer information on this screen/.test(appFlat));

/* ===================== PAYMENT BEFORE REVIEW ===================== */
console.log('\n== payment comes before review, in every branch ==');
const seqBlock = appJs.slice(appJs.indexOf('function stepSequence'), appJs.indexOf('function stepSequence') + 4000);
/* driver-parity-1: both branches (present: door, agenda, moisture, placement, count, the photo match, the after photo,
   showing the result; absent: absent, count, the photo match, the after photo, video) are followed by the SAME tail:
   payment (or the no-payment page), then the review, then the thank-you page. */
ok('customer-present and customer-absent branches both come before the payment',
  /seq = seq\.concat\(\['door', 'agenda', 'moisture', 'placement', 'count'\], match, \['photo', 'final'\]\)/.test(seqBlock) &&
  /seq = seq\.concat\(\['absent', 'count'\], match, \['photo', 'video'\]\)/.test(seqBlock));
ok('then payment, then review, in every branch',
  seqBlock.indexOf("seq.push(paymentDue(s) ? 'payment' : 'nopay')") > -1 &&
  seqBlock.indexOf("seq.push(paymentDue(s) ? 'payment' : 'nopay')") < seqBlock.indexOf("seq.push('review')"));
ok('the step groups list Pay before Review',
  orderedIn(appJs, "label: 'Pay'", "label: 'Review'").ok);

/* ===================== OPTIONAL LOAD CHECK IS OPTIONAL ===================== */
console.log('\n== the load check cannot block a route ==');
ok('it is labelled optional on the screen',
  /Optional — the route can continue without this/.test(appFlat));
ok('it can be skipped outright', /'loadcheck-skip'/.test(appJs));
ok('skipping changes nothing about the route',
  /Skipped — nothing about your route changes/.test(appFlat));
ok('reporting it is wrapped so a failure cannot escape',
  /try \{\s*sharedMirror\('LOAD_CHECK'[\s\S]{0,300}catch/.test(appJs));
/* THE INTENT, NOT THE EXACT SOURCE LINE (5.0H.81). This pinned the whole
   disabled expression as a string, so adding the route-truth condition — which
   is what stops a driver leaving the barn believing he has a route he does not
   have — read as a regression. What must stay true is that departure turns on
   the checklist and the truck, and never on the OPTIONAL load check. */
{
  /* driver-redesign-1: START TODAY turns on the gear check (the wheelbarrow and the strap, today) and the route;
     the rest of the departure checklist and the truck are on Help. */
  /* (driver-fixes-2: Start today grew a weather row above the bar, so the window reaches further back.) */
  const bar = appJs.slice(appJs.indexOf("rdMain(label, 'start-route-now'") - 3600,
                          appJs.indexOf("rdMain(label, 'start-route-now'") + 200);
  ok('START THE ROUTE turns on the gear check and the route',
     /var ok = rdBarnGearOk\(\);/.test(bar) && /'start-route-now', null, !\(ok && haveRoute\)/.test(bar), bar.slice(-220));
  ok('  and never on the optional load check',
     !/loadCheck|loadcheck|counted/i.test(bar), bar.slice(-220));
}
ok('it refuses to invent a planned piece count',
  /would be worse than nothing/i.test(appFlat));
ok('and says so on screen when it cannot work one out',
  /No planned piece count available/.test(appFlat));
ok('a driver count is never called a delivered count',
  /not what gets delivered/.test(appFlat));

/* ===================== ROLES ===================== */
console.log('\n== splitters are not delivery drivers ==');
const mkSplitter = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Splitter ' + stamp, training_status: 'NEEDS_TRAINING', driver_tier: 3 }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: mkSplitter.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const splitterId = mkSplitter.data.driver_id;
await req('/api/operator/roster', { body: { driver_id: splitterId, role: 'SPLITTER' } });

const mkDriver = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Realdriver ' + stamp, training_status: 'READY', driver_tier: 1 }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: mkDriver.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const realDriverId = mkDriver.data.driver_id;

const names = await anon('/api/driver/pair-request?names=1');
ok('a splitter is not offered in the driver name picker',
  !names.data.drivers.some((d) => d.driver_id === splitterId));
ok('a real driver still is', names.data.drivers.some((d) => d.driver_id === realDriverId));

const tryPair = await anon('/api/driver/pair-request', {
  body: { driver_id: splitterId, nonce: ('sp-' + stamp + '-').padEnd(44, 'q').slice(0, 44) }
});
eq('and cannot request a phone even if asked directly', tryPair.status, 400);

const roster = await req('/api/operator/roster');
const rosterSplitter = roster.data.drivers.find((d) => d.id === splitterId);
eq('the roster reports the role', rosterSplitter.role, 'SPLITTER');
ok('splitters are counted separately from drivers',
  typeof roster.data.counts.splitters_only === 'number' &&
  typeof roster.data.counts.drivers === 'number', roster.data.counts);
ok('and a splitter is not counted as a driver needing training',
  roster.data.counts.needs_training < roster.data.drivers.filter((d) => d.training_status === 'NEEDS_TRAINING').length ||
  roster.data.counts.splitters_only >= 1);

ok('the roster UI hides driver controls for a splitter',
  /Splitter, not a delivery driver\./.test(opJs) && /data-roster-splitter/.test(opJs));
ok('and shows what the role actually is', /function roleLabel/.test(opJs));

const badRole = await req('/api/operator/roster', { body: { driver_id: splitterId, role: 'WIZARD' } });
eq('an unknown role is refused', badRole.status, 400);

/* ===================== CUSTOMER MESSAGES, NO DATE PICKING ===================== */
console.log('\n== messages due are visible without choosing a date ==');
const orderRes = await req('/api/operator/orders', {
  body: {
    source_key: 'fr-' + stamp, customer_name: 'Fake Messages ' + stamp,
    phone: '(555) 044-' + String(stamp).slice(-4), address: stamp + ' Message Way',
    package: 'SOPHOMORE', service: 'STACKED', time_window: 'MORNING',
    requested_date: day, source_timestamp: new Date().toISOString()
  }
});
const orderId = orderRes.data.order_id;

const dueList = await req('/api/operator/messages-due');
eq('the endpoint responds', dueList.status, 200);
const ackCard = dueList.data.due.find((d) => d.order_id === orderId);
ok('a brand-new order shows an acknowledgment as due', !!ackCard, dueList.data.due.map((d) => d.kind));
eq('with the customer first name only', ackCard && ackCard.customer_first_name, 'Fake');
ok('and a draft the Operator can read before sending',
  ackCard && ackCard.suggested_text && ackCard.suggested_text.length > 40);
ok('due status is stated plainly',
  ['DUE NOW', 'DUE TODAY', 'OVERDUE'].includes(ackCard && ackCard.due_status), ackCard && ackCard.due_status);
ok('nothing here duplicates the driver ETA text',
  !/en route|on the way/i.test(JSON.stringify(dueList.data.due)));
ok('and the response says so outright', /Nothing here duplicates that/.test(dueList.data.note));

/* TODAY carries the same cards, with no date argument at all. */
const todayNoDate = await req('/api/operator/today');
/* TODAY caps each band and reports the overflow. In a database carrying every
   suite's obligations the newest card can legitimately sit behind the cap, so
   the card is looked for in the whole obligation set — the thing being tested
   is that TODAY derives it WITHOUT a date argument, not that it wins a race
   against 25 older acknowledgments. */
const todayCard = todayNoDate.data.needs_you.find((n) => n.order_id === orderId);
const todayObligation = (todayNoDate.data.obligations || [])
  .find((o) => o.entity_id === orderId);
ok('TODAY derives it without being given a date',
  !!(todayCard || todayObligation), todayNoDate.data.needs_you.map((n) => n.type));
if (todayCard) {
  ok('titled for a human', /ACKNOWLEDGE ORDER/.test(todayCard.title), todayCard.title);
  ok('and carrying the draft text', !!todayCard.suggested_text);
} else {
  /* Behind the band cap, which the endpoint must COUNT rather than lose. */
  ok('or, behind the cap, it is counted as hidden rather than lost',
    Number(todayNoDate.data.needs_more || 0) +
    Number(todayNoDate.data.needs_more_approvals || 0) > 0,
    { needs_more: todayNoDate.data.needs_more,
      needs_more_approvals: todayNoDate.data.needs_more_approvals });
}

/* A date far from today must not hide it. */
const todayOtherDate = await req('/api/operator/today?date=' + day);
ok('and it is still there when a different date is selected',
  todayOtherDate.data.needs_you.some((n) => n.order_id === orderId) ||
  (todayOtherDate.data.obligations || []).some((o) => o.entity_id === orderId));

const sent = await req('/api/operator/messages-due', {
  body: { order_id: orderId, type: 'ACK_SENT', body_text: 'sent by hand in the test' }
});
eq('confirming a send is recorded', sent.data.recorded, true);
const twice = await req('/api/operator/messages-due', {
  body: { order_id: orderId, type: 'ACK_SENT', body_text: 'again' }
});
eq('confirming twice does not log two messages', twice.data.already, true);

const afterSend = await req('/api/operator/messages-due');
ok('and it stops being due', !afterSend.data.due.some((d) => d.order_id === orderId && d.kind === 'ACKNOWLEDGMENT'));
ok('but is shown as sent today',
  afterSend.data.sent_today.some((c) => c.order_id === orderId));
const todayAfter = await req('/api/operator/today');
ok('TODAY stops asking too', !todayAfter.data.needs_you.some((n) => n.order_id === orderId));

console.log('\n== the send-by time is the Operator’s, not the code’s ==');
const settings = await req('/api/operator/settings');
eq('settings are readable', settings.status, 200);
ok('with a day-before send-by time', !!settings.data.settings.communications.day_before_send_by);
const changed = await req('/api/operator/settings', {
  body: { key: 'communications', value: { day_before_send_by: '15:30' } }
});
eq('and it can be changed', changed.data.settings.day_before_send_by, '15:30');
const badTime = await req('/api/operator/settings', {
  body: { key: 'communications', value: { day_before_send_by: 'tea time' } }
});
eq('a nonsense time is refused', badTime.status, 400);
await req('/api/operator/settings', { body: { key: 'communications', value: { day_before_send_by: '18:00' } } });

const settingsAnon = await anon('/api/operator/settings');
eq('settings need a credential', settingsAnon.status, 401);
const dueAnon = await anon('/api/operator/messages-due');
eq('so do the messages', dueAnon.status, 401);

/* ===================== TIER 2 CANNOT DAMAGE TIER 1 ===================== */
console.log('\n== a Tier 2 failure is a status line, not a stopped delivery ==');
/* THE PROPERTY, NOT THE SENTENCE (5.0H.62).

   This used to grep for the comment "never let reporting break a delivery".
   The comment moved during the 5.0H.62 rewrite of `sharedMirror` and both
   copies of this assertion failed — while the guarantee itself was intact. A
   test that watches a string is a test that fires on prose edits and stays
   silent on real ones.

   So it now checks the two things that actually make the guarantee true: the
   reporting wrapper catches, and the milestones refuse to mark themselves
   recorded unless the write is verified durable. */
{
  const mirror = appJs.slice(appJs.indexOf('function sharedMirror('),
                             appJs.indexOf('function milestoneEventId('));
  ok('the reporting wrapper catches everything', /catch \(e\)/.test(mirror), 'no catch in sharedMirror');
  ok('  and returns a result rather than throwing',
     /return \{ durable: false/.test(mirror), 'sharedMirror does not report failure');
  ok('a milestone is only believed once the write is verified',
     /if \(!mirroredDurably\(res\)\)/.test(appJs), 'milestones do not check durability');
  ok('  and a failed write tells the driver, loudly',
     /THIS PHONE COULD NOT SAVE YOUR PROGRESS/.test(appJs), 'no loud failure');
}
ok('checkpoints never block', /never blocks the route|never blocks/.test(appJs));
ok('the shared module is optional by construction',
  /with no pairing, no signal, or no backend/.test(sharedFlat));
ok('an offline sync keeps the downloaded route',
  /whatever is already on the phone/i.test(syncFlat));
ok('the load check reports through the same optional path',
  /sharedMirror\('LOAD_CHECK'/.test(appJs));

/* TEST 12, PRACTICE ISOLATION (5.0H.81F). A barn count made in practice never
   leaves the phone: the one sender of load events returns before reaching the
   server while practice is on, and LOAD_COUNTED has no other way out. */
{
  const sender = /function sharedLoadEvent\([^)]*\) \{([\s\S]*?)\n  \}/.exec(appJs);
  const body = sender ? sender[1] : '';
  ok('practice returns before any load event is recorded',
    body.indexOf('if (practiceState.active) return;') !== -1 &&
    body.indexOf('if (practiceState.active) return;') < body.indexOf('recordLoad('));
  /* The app has exactly one call that reaches the server's load door, and it is
     inside the sender checked above. A second call anywhere would be a way for a
     practice count to leave the phone. */
  ok('  and a barn count is sent only through that one sender',
    (appJs.match(/'LOAD_COUNTED'/g) || []).length === 1 &&
    /sharedLoadEvent\(n, 'LOAD_COUNTED'/.test(appJs) &&
    (appJs.match(/HSF\.shared\.recordLoad\(/g) || []).length === 1 &&
    body.indexOf('HSF.shared.recordLoad(') !== -1);
}

console.log('\n' + (failures
  ? 'FIELD-RELIABILITY FAILURES: ' + failures
  : 'FIELD RELIABILITY VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
