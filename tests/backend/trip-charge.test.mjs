/* TRIP CHARGE: AN ADDRESS, THE DRIVE, THE CHARGE, THE TOTALS (trip-charge-1, Operator 5.0H.178.0).
 *
 * Owner (Bray), 2026-11-13: "In my app, the operator can enter an address and see what the trip charge is. This makes it
 * really easy for him when he's talking to somebody on the phone: he's able to say 'Okay, yeah, it's actually going
 * to be this much.' This should be really easy for him to navigate."
 *
 *   1  the fee is the policy's, never a second copy: the owner's examples (45 free, 50 $20, 60 $30, 70 $50, 90 $90)
 *      and a Senior's three deliveries, read through GET /api/operator/trip-charge
 *   2  the totals are the 11/9 list (rev 9) on secondary wood: $345 / $145 / $49 / $1,299 plus the charge
 *   3  the copy text is the fee text HSF already sends (feeQuoteSentence), word for word, for the package picked (a
 *      Senior quotes its own charge); free says so; no "barn"; past 90 minutes is quoted like any other (owner 11/14)
 *   4  never $0 for an address nobody measured: map off, the map cannot find it, the month's budget, too busy
 *   5  the real road path: Google is asked once per address, the second ask (spelled differently) is the cache, and the
 *      usage meter says screen trip-charge; nothing about the customer is written
 *   6  the cost guard: past the hour's limit a NEW address is not bought, one already on file still answers
 *   7  input: no address, too long, not signed in; town/ZIP warnings
 *   8  the Operator: one tap from TODAY and from Help, rem only, the build is 5.0H.178.0
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/trip-charge.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { getActiveStandards, saveStandards } from '../../functions/_lib/standards.mjs';
import { recommendDeliveryFee, readPolicy } from '../../functions/_lib/delivery-fee-policy.mjs';
import { feeQuoteSentence, FEE_SENTENCE_RE } from '../../functions/_lib/long-distance.mjs';
import { tripChargeAnswer, tripChargeText, addressWarnings, minutesSaid, TRIP_SCREEN, TRIP_LOOKUPS_PER_HOUR }
  from '../../functions/_lib/trip-charge.mjs';
import { onRequestGet as tripGet } from '../../functions/api/operator/trip-charge.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin', HSF_TEST_CONTROLS: '1' };
const call = async (address, { headers = {}, auth = 'Bearer test-admin', e = env } = {}) => {
  const q = address === null ? '' : '?address=' + encodeURIComponent(address);
  const r = await tripGet({ request: new Request('https://hsf.test/api/operator/trip-charge' + q,
    { headers: { Authorization: auth, ...headers } }), env: e, params: {}, waitUntil: () => {} });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const road = (minutes, miles) => ({ 'X-HSF-Test-Road-Minutes': String(minutes), ...(miles ? { 'X-HSF-Test-Road-Miles': String(miles) } : {}) });
const count = (t) => raw.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n;

await getActiveStandards(db);
const rev9 = await saveStandards(db, { FRESHMAN: { price: 49 }, SOPHOMORE: { price: 145 }, JUNIOR: { price: 345 },
  note: 'trip-charge-1 fixture: the 11/9 list' }, { id: 'test' });
const policy = await readPolicy(db);
const before = { orders: count('orders'), quotes: count('order_distance_quotes'), audit: count('audit_log') };

console.log('\n== 1. the fee is the policy\'s (owner 10/8: free through 45, then max($20, $2/min over), nearest $5) ==');
{
  for (const [m, fee] of [[30, 0], [45, 0], [46, 2000], [50, 2000], [60, 3000], [70, 5000], [90, 9000]]) {
    const r = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(m) });
    eq(m + ' min one way: the charge', r.data.fee_cents, fee);
    eq('  the same figure recommendDeliveryFee gives an order', r.data.fee_cents,
      recommendDeliveryFee({ minutes: m, trips: 1, policy }).fee_cents);
    eq('  headline', r.data.headline, fee ? 'Trip charge: $' + fee / 100 : 'Free delivery');
  }
  const s = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(60) });
  const senior = s.data.packages.find((p) => p.package === 'SENIOR');
  eq('a Senior is 3 deliveries', senior.trips, 3);
  eq('  so its charge is the policy\'s for 3 trips ($30 x 2.5 = $75)', senior.fee_cents,
    recommendDeliveryFee({ minutes: 60, trips: 3, policy }).fee_cents);
  eq('  = $75', senior.fee_cents, 7500);
  ok('  and the screen says why', /A Senior is 3 deliveries/.test(s.data.says), s.data.says);
  const f = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(30) });
  eq('free: every package, Senior too, carries $0', f.data.packages.map((p) => p.fee_cents), [0, 0, 0, 0]);
}

console.log('\n== 2. the totals: the 11/9 list on secondary wood, plus the charge ==');
{
  eq('the fixture is rev 9', rev9.packages.JUNIOR.price, 345);
  const f = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(30, 21.4) });
  eq('free: Junior / Sophomore / Freshman / Senior', f.data.packages.map((p) => [p.label, p.total_cents]),
    [['Junior', 34500], ['Sophomore', 14500], ['Freshman', 4900], ['Senior', 129900]]);
  eq('  shown as dollars', f.data.packages.map((p) => p.total_display), ['$345', '$145', '$49', '$1,299']);
  eq('  the drive, for Lyle', f.data.drive_display, '30 minutes (about 21 miles)');
  eq('  standards revision', f.data.standards_rev, rev9.rev);
  const c = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(52, 40) });
  eq('52 min: $20 on each one-trip package, $50 on the Senior', c.data.packages.map((p) => p.total_cents),
    [36500, 16500, 6900, 129900 + 5000]);
  eq('  the line pieces add up', c.data.packages.every((p) => p.price_cents + p.fee_cents === p.total_cents), true);
  eq('  the says line', c.data.says, '7 minutes past the free 45. A Senior is 3 deliveries, so its trip charge is higher.');
  eq('minutesSaid: 80 = 1 hour 20 minutes, 60 = 1 hour', [minutesSaid(80), minutesSaid(60), minutesSaid(61)], ['1 hour 20 minutes', '1 hour', '1 hour 1 minute']);
}

console.log('\n== 3. the copy text ==');
{
  const c = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(52) });
  eq('a charge: the fee text HSF already sends, word for word', c.data.copy_text, feeQuoteSentence({ feeCents: 2000, minutes: 52 }));
  ok('  which the sent-text check recognises', FEE_SENTENCE_RE.test(c.data.copy_text));
  eq('  it reads', c.data.copy_text, 'Your address is about a 52-minute drive from where we store your firewood in Ball Ground. ' +
    'Delivery is free within 45 minutes, so there is a $20 long-distance delivery fee. Does that work for you?');
  const f = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(30) });
  eq('free', f.data.copy_text, 'Good news, delivery to your address is free! We deliver free within 45 minutes of where we store your firewood in Ball Ground.');
  for (const t of [c.data.copy_text, f.data.copy_text]) {
    ok('  no "barn", no em dash, no sign-off, no comma before a name', !/barn|—|Lyle|Bray|, Mr|, Ms/.test(t), t);
  }
  eq('tripChargeText is the one source', tripChargeText({ free: false, feeCents: 3000, minutes: 60 }), feeQuoteSentence({ feeCents: 3000, minutes: 60 }));
  const far = await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(100) });
  eq('past 90 (owner 11/14 "if they can pay, we let them pay"): quoted normally, $2 x 55 = $110', [far.data.state, far.data.fee_cents], ['CHARGE', 11000]);
  ok('  no "quote by hand" / "outside our normal area" wording anywhere', !/by hand|outside our normal area|custom quote/i.test(JSON.stringify(far.data)), far.data);
  ok('  and a copy text like any other', FEE_SENTENCE_RE.test(far.data.copy_text), far.data.copy_text);
  const pk = (await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(52) })).data.packages;
  eq('each package carries its own text: Junior / Sophomore / Freshman $20, Senior $50', pk.map((p) => p.copy_text),
    [2000, 2000, 2000, 5000].map((f) => feeQuoteSentence({ feeCents: f, minutes: 52 })));
  ok('  the Senior text says $50', /a \$50 long-distance delivery fee/.test(pk[3].copy_text), pk[3].copy_text);
  eq('  the top-level text is the Junior\'s (the default pick)', c.data.copy_text, pk[0].copy_text);
  const fp = (await call('100 Oakmont Trl, Cumming, GA 30040', { headers: road(30) })).data.packages;
  ok('  free: every package\'s text is the free text', fp.every((p) => p.copy_text === f.data.copy_text));
}

console.log('\n== 4. never $0 for an address nobody measured ==');
{
  const off = await call('100 Oakmont Trl, Cumming, GA 30040');
  eq('no Maps key: MAP_OFF, not known', [off.status, off.data.state, off.data.known], [200, 'MAP_OFF', false]);
  eq('  no fee, no totals, no text', [off.data.fee_cents, off.data.packages.length, off.data.copy_text], [null, 0, null]);
  ok('  never "free" and never $0', !/free delivery|\$0/i.test(off.data.headline + ' ' + off.data.says) || /not tell them delivery is free/.test(off.data.says), off.data);
  ok('  says to call back', /call back/.test(off.data.says), off.data.says);
  const a = (reason) => tripChargeAnswer({ address: '1 A St, Cumming 30040', road: { available: false, reason }, policy, std: rev9 });
  eq('reasons: UNROUTABLE / NO_ADDRESS = NOT_FOUND, NOT_CONFIGURED / ERROR = MAP_OFF, BUDGET_CEILING, RATE_LIMITED',
    ['UNROUTABLE', 'INCOMPLETE', 'NOT_CONFIGURED', 'ERROR', 'BUDGET_CEILING', 'RATE_LIMITED'].map((r) => a(r).state),
    ['NOT_FOUND', 'NOT_FOUND', 'MAP_OFF', 'MAP_OFF', 'MAP_BUDGET', 'BUSY']);
  ok('  none carries a figure', ['UNROUTABLE', 'NOT_CONFIGURED', 'BUDGET_CEILING', 'RATE_LIMITED'].every((r) => {
    const x = a(r); return x.fee_cents === null && !x.packages.length && !x.copy_text && !/\$/.test(x.headline); }));
}

console.log('\n== 5. the real road path: one Google ask per address, then the cache ==');
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url: String(url), body });
  const out = [];
  body.origins.forEach((o, oi) => body.destinations.forEach((d, di) => {
    const where = JSON.stringify([o, d]);
    if (/nowhere/i.test(where)) out.push({ originIndex: oi, destinationIndex: di, condition: 'ROUTE_NOT_FOUND' });
    else out.push({ originIndex: oi, destinationIndex: di, condition: 'ROUTE_EXISTS', duration: (58 * 60) + 's', distanceMeters: 72000 });
  }));
  return { ok: true, status: 200, json: async () => out, text: async () => JSON.stringify(out) };
};
const live = { ...env, HSF_MAPS_API_KEY: 'test-key-not-real', HSF_MAPS_ENABLED: 'true' };
{
  const r1 = await call('4100 Pinecrest Road, Dawsonville, GA 30534', { e: live });
  eq('first ask: Google once', calls.length, 1);
  ok('  the Route Matrix, as /distance uses', /computeRouteMatrix/.test(calls[0].url), calls[0].url);
  eq('  58 min: 13 over, $26 to the nearest $5 = $25', [r1.data.state, r1.data.minutes, r1.data.fee_cents], ['CHARGE', 58, 2500]);
  eq('  45 miles', Math.round(r1.data.miles), 45);
  const r2 = await call('4100  pinecrest rd,  Dawsonville, GA 30534', { e: live });
  eq('the same address typed differently: the cache, Google not asked', calls.length, 1);
  eq('  same answer', r2.data.fee_cents, 2500);
  const meter = raw.prepare(`SELECT outcome FROM travel_matrix_usage WHERE screen = ? ORDER BY created_at`).all(TRIP_SCREEN).map((x) => x.outcome);
  eq('the usage meter: one bought, one from the cache, screen trip-charge', meter, ['FETCHED', 'CACHE_HIT']);
  const nf = await call('1 Nowhere Lane, Atlantis, GA 39999', { e: live });
  eq('an address with no road: NOT_FOUND, no figure', [nf.data.state, nf.data.fee_cents, nf.data.copy_text], ['NOT_FOUND', null, null]);
  eq('nothing about a customer was written: orders, distance quotes, audit', [count('orders'), count('order_distance_quotes'), count('audit_log')],
    [before.orders, before.quotes, before.audit]);
}

console.log('\n== 6. the cost guard ==');
{
  const now = Date.now();
  for (let i = 0; i < TRIP_LOOKUPS_PER_HOUR; i++) {
    ins(raw, 'travel_matrix_usage', { id: 'mxu_t' + i, screen: TRIP_SCREEN, outcome: 'FETCHED', points: 2, elements_needed: 2,
      elements_billed: 2, created_at: new Date(now - (i + 1) * 60e3).toISOString() });
  }
  const n0 = calls.length;
  const busy = await call('77 Brand New Way, Cumming, GA 30041', { e: live });
  eq('past ' + TRIP_LOOKUPS_PER_HOUR + ' new addresses this hour: BUSY, Google not asked', [busy.data.state, calls.length - n0], ['BUSY', 0]);
  eq('  no figure', [busy.data.fee_cents, busy.data.copy_text], [null, null]);
  const cached = await call('4100 Pinecrest Rd, Dawsonville, GA 30534', { e: live });
  eq('an address already on file still answers, free', [cached.data.state, cached.data.fee_cents, calls.length - n0], ['CHARGE', 2500, 0]);
  const loose = await call('77 Brand New Way, Cumming, GA 30041', { e: { ...live, HSF_TRIP_CHARGE_PER_HOUR: '500', HSF_TRIP_CHARGE_PER_DAY: '500' } });
  eq('the limit is a setting (HSF_TRIP_CHARGE_PER_HOUR): raised, it is bought', [loose.data.state, calls.length - n0], ['CHARGE', 1]);
  const old = await call('12 Older Ct, Cumming, GA 30041', { e: { ...live, HSF_TRIP_CHARGE_PER_HOUR: '500', HSF_TRIP_CHARGE_PER_DAY: '31' } });
  eq('  and the day limit holds on its own', old.data.state, 'BUSY');
}
globalThis.fetch = realFetch;

console.log('\n== 7. input ==');
{
  eq('no address: 400', (await call(null)).status, 400);
  eq('blank: 400', (await call('   ')).status, 400);
  eq('too long: 400', (await call('x'.repeat(201))).status, 400);
  eq('not signed in: 401', (await call('1 A St', { auth: 'Bearer nope' })).status, 401);
  ok('no town or ZIP: said', addressWarnings('123 Main St').some((w) => /no town or ZIP/.test(w)), addressWarnings('123 Main St'));
  ok('no house number: said', addressWarnings('Pinecrest Rd, Dawsonville 30534').some((w) => /no house number/.test(w)));
  ok('typed Cumming, ZIP is Roswell: said', addressWarnings('795 Maple Hollow Rd, Cumming, 30076').some((w) => /Roswell/.test(w)),
    addressWarnings('795 Maple Hollow Rd, Cumming, 30076'));
  eq('a whole address: nothing to say', addressWarnings('100 Oakmont Trl, Cumming, GA 30040'), []);
  const w = await call('123 Main St', { headers: road(30) });
  ok('  and the answer carries it', (w.data.warnings || []).length === 1, w.data.warnings);
}

console.log('\n== 8. the Operator ==');
{
  const op = readFileSync(join(ROOT, 'operator', 'operator.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'operator', 'operator.css'), 'utf8');
  ok('Operator 5.0H.186.0', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(op));
  ok('TODAY has a Trip charge button (one tap)', /id="todayTripBtn"[^>]*data-act="trip-open"|data-act="trip-open"[^>]*id="todayTripBtn"/.test(op));
  ok('Help has a Trip charge row (one tap)', /row\('help-trip', 'Trip charge'/.test(op));
  ok('#trip opens it', /'trip'/.test(op) && /state\.screen === 'trip'\) return renderTrip\(\)/.test(op));
  ok('a package picker for the text (Junior unless tapped)', /data-act="trip-pkg"/.test(op) && /function tripPicked/.test(op));
  ok('no "quote by hand" wording on the screen', !/quote it by hand|outside our normal area/.test(op.slice(op.indexOf('function openTrip'), op.indexOf('function tripAction'))));
  ok('it asks /operator/trip-charge', /\/operator\/trip-charge\?address=/.test(op));
  const tripCss = (css.match(/\/\* TRIP CHARGE[\s\S]*?\/\* END TRIP CHARGE \*\//) || [''])[0];
  ok('its CSS is there', tripCss.length > 100);
  ok('  rem only: no px font size', !/font-size:\s*\d+(\.\d+)?px/.test(tripCss));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
