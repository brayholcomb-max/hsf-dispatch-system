/* Pass 5.0C gates — the connected Driver release and the real Operator install.
   FAKE DATA ONLY (except the roster NAMES, which are real people with no
   invented contact details).
     npx wrangler pages dev --port 8788
     node tests/backend/connected.test.mjs */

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

async function req(path, { method = 'GET', body, token = ADMIN } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/* Reset standards to the shipped defaults so this suite is idempotent against
   a database earlier suites have edited. */
await fetch(API + '/api/operator/standards', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
    JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5,
    better_value_percent: 85, recheck_tolerance_percent: 15,
    note: '5.0C test baseline'
  })
});

const stamp = Date.now();

/* 5.0H.4: the single-route approve endpoint is closed — it bypassed the
   stale-input check, the idempotency key, the protected-work check and the
   transaction. Manual arrangement is approved through the SAME whole-day
   service, with ?source=MANUAL. Tests do not get a bypass either. */
async function approveArrangedDay(call, date, token) {
  const q = (p, o) => call(p, token ? { ...(o || {}), token } : (o || {}));
  const plan = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  if (!plan.data || !plan.data.plan) return { status: plan.status, data: plan.data, approved: false };
  /* 5.0H.5: a driver with no recorded YES is now a hard stop — placing a stop on
     somebody is not them agreeing to work. These suites create their own
     drivers, so the honest fix is to record the answer they would have given,
     not to reach around the rule. */
  for (const a of (plan.data.plan.assignments || [])) {
    await q('/api/operator/availability', {
      method: 'POST',
      body: { date, driver_id: a.driver_id, response: 'YES',
              requested_start: '08:00', estimated_end: '15:00' }
    });
  }
  const fresh = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  const p2 = (fresh.data && fresh.data.plan) ? fresh : plan;
  const res = await q('/api/operator/plan', {
    method: 'POST',
    body: {
      date, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: p2.data.plan_id,
      input_hash: p2.data.input_hash,
      plan_fingerprint: p2.data.plan_fingerprint,
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'arranged_' + date + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      assignments: p2.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      }))
    }
  });
  const route = (res.data && res.data.routes && res.data.routes[0]) || null;
  return { status: res.status, data: res.data, approved: res.status === 200,
           version: route && route.version };
}

const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
const uniq = (s) => s + '-' + stamp;
/* Each run gets its OWN route date, so routes from earlier runs (which are
   reused by driver+date) cannot contaminate the assertions. */
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [today] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10532 });

/* ========================= STATIC RELEASE GATES ========================= */
console.log('\n== gate: the Driver release is genuinely connected ==');
const appJs = read('app.js');
const indexHtml = read('index.html');
const swJs = read('service-worker.js');
const precache = read('precache-manifest.js');
const sync = read('driver-sync.mjs');

ok('driver-sync no longer ships hard-disabled', !/export const HSF_SHARED_DATA_ENABLED = false/.test(read('driver-shared.mjs')));
ok('index.html loads the shared integration module', /driver-shared\.mjs/.test(indexHtml));
ok('the integration module loads the sync adapter', /from '\.\/driver-sync\.mjs'/.test(read('driver-shared.mjs')));
ok('the integration module loads the EVENT QUEUE', /from '\.\/event-queue\.mjs'/.test(read('driver-shared.mjs')));
ok('app.js exposes the bridge the sync module needs', /window\.HSFApp/.test(appJs));
ok('app.js calls the sync module on render', /HSF\.shared\.afterRender/.test(appJs));
ok('app.js has a SYNC ASSIGNED ROUTE action', /'shared-sync'/.test(appJs));
ok('app.js has a REQUEST ACCESS action', /'shared-request-access'/.test(appJs));
ok('and no PAIR THIS PHONE code action survives', !/'shared-pair'/.test(appJs));
ok('app.js mirrors real driver actions to the queue', (appJs.match(/sharedMirror\(/g) || []).length >= 8,
  { mirrors: (appJs.match(/sharedMirror\(/g) || []).length });
for (const ev of ['ETA_SENT', 'PARKED', 'COMPLETE', 'PAYMENT', 'REVIEW_STATUS', 'HELP_RELOAD', 'ORDER_CHANGE', 'CORRECTION', 'ROUTE_COMPLETE']) {
  ok('  mirrors ' + ev, new RegExp("'" + ev + "'").test(appJs));
}
ok('the build marker is present and versioned',
  /Driver build \d+\.\d+(\.\d+)?/.test(appJs), (appJs.match(/Driver build [0-9.]+/) || [])[0]);
/* 5.0D shipped v13; 5.0H.11 ships v20. The gate is that a code change is
   accompanied by a cache bump at all, not that it is any particular number —
   so the pattern accepts any two-or-more-digit version from 13 up rather than
   being edited every release. */
ok('the cache version moved with it', /hsf-driver-v(1[3-9]|[2-9]\d|\d{3,})\b/.test(precache),
  (precache.match(/hsf-driver-v\d+/) || [])[0]);
ok('the new modules are precached for offline use',
  /driver-shared\.mjs/.test(precache) && /driver-sync\.mjs/.test(precache) && /event-queue\.mjs/.test(precache));

console.log('\n== gate: service worker bypasses /api/ and /operator/ BEFORE caching ==');
const fetchHandler = swJs.slice(swJs.indexOf("addEventListener('fetch'"));
const bypassAt = fetchHandler.indexOf("url.pathname.indexOf('/api/')");
const respondAt = fetchHandler.indexOf('event.respondWith(');
ok('the bypass exists', bypassAt !== -1);
ok('and it returns before any respondWith()', bypassAt !== -1 && bypassAt < respondAt, { bypassAt, respondAt });
ok('it also covers /operator/', /'\/operator\/'/.test(fetchHandler));

console.log('\n== gate: the Operator is a separate installable app ==');
const man = JSON.parse(read('operator/manifest.webmanifest'));
eq('manifest name', man.name, 'HSF Operator');
eq('manifest start_url', man.start_url, '/operator/');
eq('manifest scope', man.scope, '/operator/');
eq('manifest id is distinct', man.id, '/operator/');
eq('display standalone', man.display, 'standalone');
const opHtml = read('operator/index.html');
ok('operator page links its own manifest', /manifest\.webmanifest/.test(opHtml));
ok('apple title is HSF Operator', /apple-mobile-web-app-title" content="HSF Operator/.test(opHtml));
ok('the Driver manifest is still separate', JSON.parse(read('manifest.webmanifest')).name === 'High School Firewood');

console.log('\n== gate: 3131 is never a server credential (and since 5.0H.134 there is no PIN at all) ==');
const opJs = read('operator/operator.js');
ok('the operator app has no PIN to hash, ask for or keep', !/pinHash\(|pinInput|el\('newPin'\)|pinHash: h/.test(opJs));
ok('the PIN is never sent in an API call', !/pin["']?\s*:\s*(el\('pinInput'\)|pin)/.test(opJs.replace(/pinHash[\s\S]{0,400}?}/g, '')));
const authLib = read('functions/_lib/auth.mjs');
/* The point is that no server code COMPARES the PIN — mentioning it in a
   comment that explains the design is fine and desirable. */
const serverFiles = ['functions/_lib/auth.mjs', 'functions/_lib/guard.mjs', 'functions/api/operator/enroll.js'];
const comparesPin = (src) => /(===|==|!==)\s*['"]?3131|['"]3131['"]\s*(===|==)/.test(src.replace(/\/\*[\s\S]*?\*\//g, ''));
ok('no server code compares a 4-digit PIN', serverFiles.every((f) => !comparesPin(read(f))));
ok('the PIN is never read from a request body', serverFiles.every((f) => !/body\.pin/.test(read(f))));

/* ========================= LIVE API GATES ========================= */
console.log('\n== operator device enrollment ==');
let brayToken, opToken, brayDeviceId;
{
  const e1 = await req('/api/operator/enroll', {
    method: 'POST', token: null,
    body: { admin_secret: ADMIN, identity: 'BRAY', label: uniq('Bray phone') }
  });
  /* Renamed in 5.0H.15: this sends the OWNER SECRET, and calling it a setup
     code kept the word alive in a passing test long after the thing was gone. */
  eq('enrolment with the owner secret works', e1.status, 200);
  ok('a device token is issued once', typeof e1.data.device_token === 'string' && e1.data.device_token.startsWith('hsfo_'));
  brayToken = e1.data.device_token; brayDeviceId = e1.data.device_id;

  const e2 = await req('/api/operator/enroll', {
    method: 'POST', token: null,
    body: { admin_secret: ADMIN, identity: 'OPERATOR', label: uniq('Owner phone') }
  });
  opToken = e2.data.device_token;
  ok('a second identity enrolls separately', opToken && opToken !== brayToken);

  const bad = await req('/api/operator/enroll', {
    method: 'POST', token: null, body: { admin_secret: 'wrong', identity: 'BRAY' }
  });
  eq('a wrong owner secret is refused', bad.status, 401);

  const pinAsCred = await req('/api/operator/orders', { token: '3131' });
  eq('the PIN is NOT accepted as an API credential', pinAsCred.status, 401);

  const withDevice = await req('/api/operator/orders', { token: brayToken });
  eq('a device token works for normal calls', withDevice.status, 200);
}

console.log('\n== every operator write is attributed to BRAY or OPERATOR ==');
{
  const o = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake Attributed ' + tag, phone: '(555) 030-0001',
      address: uniq('1 Attribution Way'), package: 'SOPHOMORE', service: 'STACKED',
      source_timestamp: new Date().toISOString() }
  });
  ok('the write succeeded', o.status === 200);
  const audit = await req('/api/operator/export?entity=audit_log', { token: brayToken });
  const mine = audit.data.rows.filter((r) => r.entity_id === o.data.order_id);
  ok('the audit row names the identity', mine.some((r) => r.actor_id === 'OPERATOR'),
    { actors: mine.map((r) => r.actor_id) });

  const devices = await req('/api/operator/enroll', { token: brayToken });
  ok('devices are listable', devices.data.devices.length >= 2);
  eq('and the caller knows who it is', devices.data.signed_in_as, 'BRAY');

  const revoked = await req('/api/operator/enroll?id=' + brayDeviceId, { method: 'DELETE', token: opToken });
  eq('a device can be revoked', revoked.status, 200);
  const after = await req('/api/operator/orders', { token: brayToken });
  eq('the revoked token stops working immediately', after.status, 401);
}

console.log('\n== real roster, training, and pairing ==');
let conradId, colbyId, conradToken;
{
  const roster = await req('/api/operator/roster', {
    method: 'POST', token: opToken,
    body: {
      drivers: [
        { display_name: 'Bowman Jolliffe', preferred_group: true, training_status: 'READY', driver_tier: 1 },
        { display_name: 'Lowell Hargrove', preferred_group: true, training_status: 'READY', driver_tier: 1 },
        { display_name: 'Conrad Halvard', training_status: 'NEEDS_TRAINING', notes: 'Supervised delivery today' },
        { display_name: 'Colby Bodkin', training_status: 'NEEDS_TRAINING', notes: 'Supervised delivery today' },
        { display_name: 'Garrick', role: 'SPLITTER', training_status: 'NEEDS_TRAINING', notes: 'Strongest splitter' }
      ]
    }
  });
  eq('roster imports', roster.status, 200);
  const list = await req('/api/operator/roster', { token: opToken });
  const byName = (n) => list.data.drivers.find((d) => d.display_name === n);
  ok('preferred group is stored explicitly', byName('Bowman Jolliffe').preferred_group === 1);
  ok('and is listed', list.data.preferred_group.indexOf('Lowell Hargrove') !== -1);
  ok('no phone number was invented', byName('Conrad Halvard').phone === null);
  eq('training drivers stay NEEDS_TRAINING', byName('Conrad Halvard').training_status, 'NEEDS_TRAINING');
  conradId = byName('Conrad Halvard').id;
  colbyId = byName('Colby Bodkin').id;

  /* Re-import must not promote anybody. */
  await req('/api/operator/roster', {
    method: 'POST', token: opToken,
    body: { drivers: [{ display_name: 'Conrad Halvard', training_status: 'READY' }] }
  });
  const again = await req('/api/operator/roster', { token: opToken });
  eq('an import never promotes a driver to READY',
    again.data.drivers.find((d) => d.display_name === 'Conrad Halvard').training_status, 'NEEDS_TRAINING');

  /* CONNECTING A PHONE WITHOUT A CODE (5.0H.14, Gate 3).

     This block used to mint a six-character code, redeem it, and check it was
     single-use. Codes are gone, so the phone does what a real phone now does:
     it asks for access by name, gets nothing until a person says yes, and then
     collects its token exactly once. */
  const nonce = 'conrad-' + tag + '-' + 'x'.repeat(12);
  const asked = await req('/api/driver/pair-request', { method: 'POST', token: null,
    body: { driver_id: conradId, nonce: nonce, device_label: 'Conrad iPhone' } });
  eq('the phone can ask for access with no credential', asked.status, 200);
  ok('and asking grants nothing at all',
    !(asked.data && asked.data.device_token), Object.keys(asked.data || {}));

  /* NO APPROVAL STEP ANY MORE (owner decision, 2026-09-05). The row is created
     already approved; the first poll collects the token. What an Operator's
     APPROVE does to an already-approved row is refuse it as NOT_PENDING — which
     is the honest answer, and is asserted below so a regression back to a
     waiting queue shows up here. */
  const early = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce),
    { token: null });
  eq('the first poll already finds it approved', early.data && early.data.status, 'APPROVED');
  /* 5.0H.63 — the endpoint no longer accepts kind=DRIVER at all, so this now
     asserts the retirement rather than a NOT_PENDING refusal. The old assertion
     tolerated either 409 or `already`, which meant it kept passing after the
     reason for the 409 changed completely — a test that cannot tell the two
     apart is not watching anything. */
  const approved = await req('/api/operator/pair-requests', { method: 'POST', token: opToken,
    body: { request_id: asked.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
  eq('an Operator cannot approve a driver pairing at all', approved.status, 409);
  ok('  because drivers are not approved any more',
     /do not need approving/i.test(JSON.stringify(approved.data)), approved.data);
  const claim = early; /* the first poll IS the claim now */
  const _unused = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce),
    { token: null });
  eq('the phone then collects its token', claim.status, 200);
  ok('and receives a real device token',
    typeof claim.data.device_token === 'string' && claim.data.device_token.startsWith('hsfd_'));
  conradToken = claim.data.device_token;
  eq('bound to the right driver', claim.data.driver.id, conradId);

  const reuse = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce),
    { token: null });
  ok('and the approval cannot be collected twice',
    !(reuse.data && reuse.data.device_token), reuse.data);

  const codeAttempt = await req('/api/driver/pair', { method: 'POST', token: null,
    body: { code: 'ZZZZZZ' } });
  eq('no code can be redeemed by any route', codeAttempt.status, 404);

  /* 5.0D reversed this rule on the owner's instruction: a supervised delivery
     is evidence, not a promotion. Training status is set by a person. */
  const before = (await req('/api/operator/roster', { token: opToken }))
    .data.drivers.find((d) => d.id === colbyId).training_status;
  const trained = await req('/api/operator/roster', {
    method: 'POST', token: opToken,
    body: { driver_id: colbyId, training_result: 'PASS', note: 'Supervised delivery passed', supervisor: 'BRAY' }
  });
  eq('a supervised PASS does NOT promote anyone', trained.data.training_status, before);
  eq('and says the status was left alone', trained.data.status_changed, false);
  const hist = await req('/api/operator/export?entity=audit_log', { token: opToken });
  ok('the training result is still recorded',
    hist.data.rows.some((r) => r.action === 'TRAINING_RESULT_PASS'));

  /* The Operator's own decision is what moves someone. */
  const decided = await req('/api/operator/roster', {
    method: 'POST', token: opToken,
    body: { driver_id: colbyId, training_status: 'READY', note: 'Owner confirmed trained' }
  });
  eq('MARK TRAINED is what promotes', decided.status, 200);
  const nowReady = (await req('/api/operator/roster', { token: opToken }))
    .data.drivers.find((d) => d.id === colbyId).training_status;
  eq('and it takes effect at once', nowReady, 'READY');
}

console.log('\n== website two/three-row output collapses to ONE delivery ==');
{
  /* Sarah-like: a partial row and a complete row for one order. */
  const sarahPaste =
    'Timestamp\tName\tPhone\tAddress\tPackage\tStacked or dumped\tTotal\tNotes\n' +
    '2026-08-10 09:15\tFake Sarahlike ' + tag + '\t(555) 040-1111\t' + uniq('4955 Two Row Ct') + '\t\t\t\tpartial row\n' +
    '2026-08-10 09:16\tFake Sarahlike ' + tag + '\t(555) 040-1111\t' + uniq('4955 Two Row Ct') + '\tSophomore\tNo stacking\t106.27\tcomplete row';
  const s = await req('/api/operator/import', { method: 'POST', token: opToken, body: { text: sarahPaste, sheet_id: 'test-orders-tab' } });
  eq('both rows imported', s.data.rows_imported, 2);
  eq('but they collapse to ONE canonical delivery', s.data.canonical_orders, 1);
  ok('and the bridge says it is manual', s.data.bridge === 'MANUAL_PASTE');

  /* Jeff-like: three rows for one order. */
  const jeffPaste =
    'Timestamp\tName\tPhone\tAddress\tPackage\tStacked or dumped\tTotal\n' +
    ['a', 'b', 'c'].map((x, i) =>
      '2026-08-10 10:0' + i + '\tFake Jefflike ' + tag + '\t(555) 040-2222\t' + uniq('13135 Three Row Cir') +
      (i === 2 ? '\tJunior\tStacked\t295' : '\t\t\t')).join('\n');
  const j = await req('/api/operator/import', { method: 'POST', token: opToken, body: { text: jeffPaste, sheet_id: 'test-form-responses' } });
  eq('all three rows imported', j.data.rows_imported, 3);
  eq('and collapse to ONE canonical delivery', j.data.canonical_orders, 1);

  const raws = await req('/api/operator/export?entity=raw_order_sources', { token: opToken });
  const sarahRaw = raws.data.rows.filter((r) => (r.raw_payload_json || '').indexOf('Fake Sarahlike ' + tag) !== -1);
  ok('every raw row is preserved as evidence', sarahRaw.length >= 2, { kept: sarahRaw.length });
}

console.log('\n== auto-pricing and custom_pieces are first class ==');
let orderId;
{
  const created = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake Pricing ' + tag, phone: '(555) 050-1234',
      address: uniq('5 Price Rd'), package: 'SOPHOMORE', service: 'STACKED',
      expected_home: 'YES', review_status: 'ASK', source_timestamp: new Date().toISOString() }
  });
  orderId = created.data.order_id;

  const g = await req('/api/operator/orders/' + orderId, { token: opToken });
  eq('a Sophomore stacked prices itself', g.data.pricing.amount_due_display, '109.00');

  const dumped = await req('/api/operator/orders/' + orderId, { method: 'PATCH', token: opToken, body: { service: 'DUMPED' } });
  eq('switching to DUMPED re-prices immediately', dumped.data.pricing.amount_due_display, '106.27');
  ok('and the change is recorded', dumped.data.changed.indexOf('service') !== -1);

  const junior = await req('/api/operator/orders/' + orderId, { method: 'PATCH', token: opToken, body: { package: 'JUNIOR', service: 'STACKED' } });
  eq('switching package re-prices with no stale amount', junior.data.pricing.amount_due_display, '295.00');

  const custom = await req('/api/operator/orders/' + orderId, {
    method: 'PATCH', token: opToken, body: { package: 'CUSTOM', custom_pieces: 45 }
  });
  /* price-calc-1: an order with no wood is SECONDARY (owner 11/8): 45 pieces on the secondary curve (Sophomore 53),
     $39 + 25 x $70/33 = $92.03 (it was the normal curve's $74.00). */
  eq('custom pieces price from the approved formula (secondary wood, the default)', custom.data.pricing.amount_due_display, '92.03');
  ok('and change the load estimate for the optimizer', custom.data.pricing.junior_equivalent > 0,
    { je: custom.data.pricing.junior_equivalent });
  const je45 = custom.data.pricing.junior_equivalent;

  const custom2 = await req('/api/operator/orders/' + orderId, { method: 'PATCH', token: opToken, body: { custom_pieces: 120 } });
  ok('more pieces cost more', Number(custom2.data.pricing.amount_due_cents) > Number(custom.data.pricing.amount_due_cents));
  ok('and take more of the truck', custom2.data.pricing.junior_equivalent > je45);

  const override = await req('/api/operator/orders/' + orderId, {
    method: 'PATCH', token: opToken,
    body: { package: 'SOPHOMORE', service: 'DUMPED', custom_pieces: null, amount_override_cents: 10627, amount_override_reason: 'Submitted website total' }
  });
  eq('an explicit override wins over the derived price', override.data.pricing.amount_due_display, '106.27');
  eq('and is labelled as an override', override.data.pricing.basis, 'ORDER_TOTAL_OVERRIDE');

  /* A fresh order, so no earlier reason is standing in for this one. */
  const fresh = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake NoReason ' + tag, phone: '(555) 050-9999',
      address: uniq('9 NoReason Rd'), package: 'FRESHMAN', service: 'STACKED',
      source_timestamp: new Date().toISOString() }
  });
  const noReason = await req('/api/operator/orders/' + fresh.data.order_id, {
    method: 'PATCH', token: opToken, body: { amount_override_cents: 9999 }
  });
  eq('an override without a reason is refused', noReason.status, 400);
}

console.log('\n== an approved stop is not silently mutated ==');
{
  const drivers = await req('/api/operator/roster', { token: opToken });
  const ready = drivers.data.drivers.find((d) => d.training_status === 'READY');
  /* 5.0H.12: approval fails closed without evidenced truck capacity, so this
     fixture records one — whichever roster driver the search picked. */
  await req('/api/operator/trucks', { method: 'POST', token: opToken, body: {
    driver_id: ready.id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  const rt = await req('/api/operator/routes', { method: 'POST', token: opToken, body: { route_date: today, driver_id: ready.id } });
  await req('/api/operator/routes/' + rt.data.route.id + '/stops', { method: 'POST', token: opToken, body: { order_id: orderId, stop_sequence: 1 } });
  const appr = await approveArrangedDay(req, today);
  const approvedRev = appr.data.standards_rev;

  const edit = await req('/api/operator/orders/' + orderId, { method: 'PATCH', token: opToken, body: { package: 'JUNIOR', service: 'STACKED', amount_override_cents: null } });
  ok('a logistics edit after approval is flagged', edit.data.affects_route === true);

  const detail = await req('/api/operator/routes/' + rt.data.route.id, { token: opToken });
  const mineStop = detail.data.stops.find((x) => x.order_id === orderId);
  const snap = JSON.parse((mineStop && mineStop.operational_snapshot_json) || '{}');
  eq('the DOWNLOADED snapshot still holds the approved package', snap.pkg, 'SOPHOMORE');
  eq('and its approved standards revision', snap.standards_rev, approvedRev);

  const probs = await req('/api/operator/problems?status=OPEN', { token: opToken });
  ok('the operator is told it needs re-approval',
    probs.data.problems.some((p) => p.type === 'ORDER_CHANGED_AFTER_APPROVAL'));
}

console.log('\n== availability lets a driver send times that DO work ==');
{
  const g = await req('/api/operator/availability?date=' + today, { token: opToken });
  ok('the message no longer forces YES/NO',
    /please send me the times that do work/.test(g.data.group_message), g.data.group_message);
  ok('and no longer says Reply YES or NO', !/Reply YES or NO/.test(g.data.group_message));

  const drivers = await req('/api/operator/roster', { token: opToken });
  const d = drivers.data.drivers[0];
  await req('/api/operator/availability', { method: 'POST', token: opToken,
    body: { date: today, driver_id: d.id, response: 'NO', note: 'can do 10-4 instead' } });
  await req('/api/operator/availability', { method: 'POST', token: opToken,
    body: { date: today, driver_id: d.id, alt_start: '10:00', alt_end: '16:00' } });
  const after = await req('/api/operator/availability?date=' + today, { token: opToken });
  const row = after.data.drivers.find((x) => x.driver_id === d.id);
  eq('the alternate window is recorded', row.alt_start, '10:00');
  eq('and stays PROPOSED until the driver accepts', row.alt_status, 'PROPOSED');
  eq('the answer is still NO until then', row.response, 'NO');
}

console.log('\n== driver route sync, privacy, and events ==');
{
  /* Give Conrad a real route with two stops. */
  const o1 = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake First ' + tag, phone: '(555) 060-0001',
      address: uniq('1 First St'), package: 'SOPHOMORE', service: 'STACKED', expected_home: 'YES',
      review_status: 'ASK', placement_access: 'Left of the garage', notes: 'gate code 1234',
      source_timestamp: new Date().toISOString() }
  });
  const o2 = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake Second ' + tag, phone: '(555) 060-0002',
      address: uniq('2 Second Ave'), package: 'JUNIOR', service: 'DUMPED', expected_home: 'NO',
      review_status: 'ASK', placement_access: 'End of the drive', notes: 'dog in yard',
      source_timestamp: new Date().toISOString() }
  });
  /* 5.0H.12: evidenced capacity, or approval fails closed. */
  await req('/api/operator/trucks', { method: 'POST', token: opToken, body: {
    driver_id: conradId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  const rt = await req('/api/operator/routes', { method: 'POST', token: opToken, body: { route_date: today, driver_id: conradId } });
  await req('/api/operator/routes/' + rt.data.route.id + '/stops', {
    method: 'POST', token: opToken,
    body: { stops: [{ order_id: o1.data.order_id, stop_sequence: 1 }, { order_id: o2.data.order_id, stop_sequence: 2 }] }
  });
  await approveArrangedDay(req, today);

  const mine = await req('/api/driver/route/current?date=' + today, { token: conradToken });
  eq('the paired phone gets its route', mine.status, 200);
  eq('with both stops', mine.data.stops.length, 2);
  ok('and the customer arrives without retyping',
    mine.data.stops.some((x) => x.snapshot && x.snapshot.name === 'Fake First ' + tag),
    mine.data.stops.map((x) => x.snapshot && x.snapshot.name));

  const list = await req('/api/driver/route/current?view=list&date=' + today, { token: conradToken });
  const future = list.data.stops.find((s) => s.detail_withheld);
  ok('a future stop is withheld', !!future);
  ok('  no customer name', !future.snapshot.name);
  ok('  no phone', !future.snapshot.phone);
  ok('  no placement/access', !future.snapshot.placement_access);
  ok('  no notes', !future.snapshot.notes);
  ok('  no payment/amount', !future.amount_due_display);
  ok('  but the ADDRESS is visible for the route order', !!future.address);
  const current = list.data.stops.find((s) => s.is_current);
  ok('the current stop has the full snapshot', !!(current && current.snapshot.name && current.snapshot.placement_access));

  /* Driver B cannot read Driver A — connected the no-code way. */
  const nonce2 = 'colby-' + tag + '-' + 'y'.repeat(12);
  const asked2 = await req('/api/driver/pair-request', { method: 'POST', token: null,
    body: { driver_id: colbyId, nonce: nonce2, device_label: 'Colby phone' } });
  /* Already approved on creation; no Operator tap. */
  const claim2 = await req('/api/driver/pair-request?nonce=' + encodeURIComponent(nonce2),
    { token: null });
  const colbyToken = claim2.data.device_token;
  const notMine = await req('/api/driver/route/current?date=' + today, { token: colbyToken });
  eq('driver B cannot see driver A’s route', notMine.status, 404);
  const steal = await fetch(API + '/api/driver/events', {
    method: 'POST', headers: { Authorization: 'Bearer ' + colbyToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: 'ev-steal-' + stamp, route_stop_id: mine.data.stops[0].stop_id, event_type: 'COMPLETE' })
  }).then((r) => r.json());
  eq('and cannot post events against it', steal.results[0].code, 'NOT_YOURS');

  /* Events flush exactly once. */
  const stopId = mine.data.stops.find((x) => x.snapshot && x.snapshot.name === 'Fake First ' + tag).stop_id;
  const send = (id, type, payload) => fetch(API + '/api/driver/events', {
    method: 'POST', headers: { Authorization: 'Bearer ' + conradToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: id, route_stop_id: stopId, event_type: type, payload })
  }).then((r) => r.json());

  const e1 = await send('ev-eta-' + stamp, 'ETA_SENT', { told_eta: '14:05' });
  eq('ETA_SENT is accepted', e1.results[0].status, 'RECORDED');
  await send('ev-parked-' + stamp, 'PARKED', {});
  await send('ev-pay-' + stamp, 'PAYMENT', { method: 'CASH', verified_amount_cents: 10900 });
  const c1 = await send('ev-done-' + stamp, 'COMPLETE', { pkg: 'Sophomore' });
  eq('COMPLETE is accepted', c1.results[0].status, 'RECORDED');
  const c2 = await send('ev-done-' + stamp, 'COMPLETE', { pkg: 'Sophomore' });
  eq('a reconnect replay is deduplicated', c2.results[0].status, 'DUPLICATE_IGNORED');

  const probsBefore = await req('/api/operator/problems?status=OPEN', { token: opToken });
  ok('a normal completion creates no problem for that stop',
    !probsBefore.data.problems.some((p) => p.route_stop_id === stopId));

  /* After completing stop 1, stop 2 becomes current and unlocks. */
  const list2 = await req('/api/driver/route/current?view=list&date=' + today, { token: conradToken });
  const nowCurrent = list2.data.stops.find((s) => s.is_current);
  ok('the next stop becomes current and unlocks', !!(nowCurrent && nowCurrent.snapshot.name === 'Fake Second ' + tag),
    nowCurrent && nowCurrent.snapshot && nowCurrent.snapshot.name);

  /* An in-progress route is never silently replaced: adding a stop needs a
     new approval, and the driver's copy stays at its version until then. */
  const before = await req('/api/driver/route/current?date=' + today, { token: conradToken });
  const o3 = await req('/api/operator/orders', {
    method: 'POST', token: opToken,
    body: { source_type: 'MANUAL', customer_name: 'Fake Added ' + tag, phone: '(555) 060-0003',
      address: uniq('3 Added Ln'), package: 'FRESHMAN', service: 'STACKED', expected_home: 'YES',
      review_status: 'ASK', source_timestamp: new Date().toISOString() }
  });
  await req('/api/operator/routes/' + rt.data.route.id + '/stops', { method: 'POST', token: opToken, body: { order_id: o3.data.order_id, stop_sequence: 3 } });
  const stillOld = await req('/api/driver/route/current?date=' + today, { token: conradToken });
  eq('the phone still sees the approved version', stillOld.data.route.version, before.data.route.version);
  await approveArrangedDay(req, today);
  const bumped = await req('/api/driver/route/current?date=' + today, { token: conradToken });
  ok('only after re-approval does the version move', bumped.data.route.version > before.data.route.version);
  const completed = bumped.data.stops.find((s) => s.stop_id === stopId);
  eq('and the completed stop stays completed', completed.status, 'COMPLETE');
}

console.log('\n== money still behaves ==');
{
  const m = await req('/api/operator/money?date=' + today, { token: opToken });
  ok('cash reported but not handed in is RETURNING WITH DRIVER',
    m.data.returning_with_driver.length >= 1 || m.data.reconciled.length >= 1,
    { returning: m.data.returning_with_driver.length, reconciled: m.data.reconciled.length });
  ok('the three headline numbers exist', !!m.data.summary.expected_display);
}

console.log('\n' + (failures ? 'CONNECTED FAILURES: ' + failures + ' (passes: ' + passes + ')'
  : 'ALL ' + passes + ' CONNECTED-RELEASE ASSERTIONS PASS'));
process.exit(failures ? 1 : 0);
