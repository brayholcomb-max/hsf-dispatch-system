/* ADDRESS TRUTH (address-truth-1, migration 0110, Operator 5.0H.144.0 / Driver 4.26.3).
 *
 * Production 2026-10-23: Conrad's map button took him to the wrong town. Greg Hallingham typed "795 Maple Hollow Rd, Cumming,
 * 30076" (Roswell), Nancy Mallingham "311 Willow Bend Trail, Cumming 30115" (Canton), Shawn Bansworth "2972 Fern Creek Rd, Cumming,
 * 30518" (Buford). Those three typed strings are the fixtures of section 1 (pure functions: nothing is stored).
 *
 *   1  the town/ZIP check: the three real cases are NEEDS_LOOK with the right suggestion and card words; typos,
 *      aliases, no commas, ZIP+4, "4015, Night Sky Ln" and Big Canoe are not; no ZIP / no house number are NEEDS_LOOK
 *   2  what the map says: partial, street-level, area, several candidates, not found, ZIP/town differ (Routes and
 *      Geocoding API bodies), and one lookup per distinct address (the cache)
 *   3  intake never fails when the map is down (website bridge and by-hand order), and nothing is fetched when it is off
 *   4  intake with a working map: VERIFIED with the point; a wrong town is NEEDS_LOOK with the suggestion's point
 *   5  USE THIS / KEEP AS TYPED, the stale-card refusal, the TODAY obligation, the order sheet, the backfill
 *   6  the send names an address that needs a look, and is not blocked by it
 *   7  the driver: nav_point live on the route (also withheld stops), the seed and refresh, and the URLs carry coordinates
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/address-truth.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import {
  judgeAddress, parseAddress, cardWords, interpretRoutesGeocode, interpretGeocodingApi, lookupAddress, geocoderFor,
  navPointFor, navUrls, checkOrderAddress, addressTruthOf
} from '../../functions/_lib/address-truth.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { onRequestPost as ordersPost } from '../../functions/api/operator/orders.js';
import { onRequestGet as orderGet, onRequestPatch as orderPatch } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestPost as addressPost } from '../../functions/api/operator/orders/[orderId]/address.js';
import { onRequestGet as checkGet, onRequestPost as checkPost } from '../../functions/api/operator/address-check.js';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { preflight } from '../../functions/_lib/day-commit.mjs';
import { stopSeedFromSnapshot, navPointSeed, refreshStopNav } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* No real network, ever: every fetch in this file is counted and refused unless a test installs its own. */
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('NETWORK (refused by the test)'); };
process.on('exit', () => { globalThis.fetch = realFetch; });

const HOUSE = { status: 'OK', precision: 'ADDRESS', partial: false, candidates: 1, lat: 34.07413, lng: -84.32196 };

console.log('\n== 1. the town and the ZIP (the three real cases, typed exactly as they arrived) ==');
{
  const greg = judgeAddress('795 Maple Hollow Rd, Cumming, 30076');
  eq('Greg Hallingham: NEEDS_LOOK', greg.status, 'NEEDS_LOOK');
  eq('  because the town and the ZIP disagree', greg.reasons.map((r) => r.code), ['TOWN_ZIP_MISMATCH']);
  eq('  suggested: the street, the ZIP\'s town, GA, the ZIP', greg.suggested, '795 Maple Hollow Rd, Roswell, GA 30076');
  eq('  the card, word for word', greg.says,
    'Check this address: typed Cumming, but 30076 is Roswell. Use 795 Maple Hollow Rd, Roswell, GA 30076?');
  eq('  even when the map found a house there (Google does not flag a wrong town)', judgeAddress('795 Maple Hollow Rd, Cumming, 30076', HOUSE).status, 'NEEDS_LOOK');
  const nancy = judgeAddress('311 Willow Bend Trail, Cumming 30115');
  eq('Nancy Mallingham: NEEDS_LOOK, Canton', [nancy.status, nancy.suggested], ['NEEDS_LOOK', '311 Willow Bend Trail, Canton, GA 30115']);
  const shawn = judgeAddress('2972 Fern Creek Rd, Cumming, 30518');
  eq('Shawn Bansworth: NEEDS_LOOK, Buford', [shawn.status, shawn.suggested], ['NEEDS_LOOK', '2972 Fern Creek Rd, Buford, GA 30518']);
  eq('  and the corrected three are VERIFIED with a house-level match',
    ['795 Maple Hollow Rd, Roswell, GA 30076', '311 Willow Bend Trail, Canton, GA 30115', '2972 Fern Creek Rd, Buford, GA 30518']
      .map((a) => judgeAddress(a, HOUSE).status), ['VERIFIED', 'VERIFIED', 'VERIFIED']);
  eq('  with no map at all, a correct address is NOT_CHECKED (never VERIFIED by text alone)',
    judgeAddress('795 Maple Hollow Rd, Roswell, GA 30076').status, 'NOT_CHECKED');

  for (const a of ['123 Zzmaple St, Cumming, GA 30040', '123 Zzmaple St Cumming GA 30040-1234', '123 Zzmaple St, Cummings, GA 30041',
    '5 Zzpark Pkwy Johns Creek 30097', '5 Zzpark Pkwy, Johns Creek, GA 30005', '9 Zzhill Rd, Milton, GA 30004', '9 Zzhill Rd, Sugar Hill 30518',
    '4015, Night Sky Ln, Cumming 30041', '343 Birchwood Trail, Big Canoe, GA 30143', '12 Old Alpharetta Rd, 30041',
    '795 Maple Hollow Rd, Roswell, GA 30076, USA']) {
    eq('not a mismatch: ' + a, judgeAddress(a, HOUSE).status, 'VERIFIED');
  }
  eq('a comma after the house number is not a missing number', parseAddress('4015, Night Sky Ln, Cumming 30041').number, '4015');
  eq('a 5-digit house number is not a ZIP', parseAddress('10001 Zzbrixton Place').zip, '');
  eq('no ZIP: NEEDS_LOOK', judgeAddress('7050 Zzbrixton Place, Suwanee', HOUSE).reasons.map((r) => r.code), ['NO_ZIP']);
  eq('  but with the map off it waits for the map (NOT_CHECKED, no card)', judgeAddress('7050 Zzbrixton Place, Suwanee').status, 'NOT_CHECKED');
  eq('  likewise no house number with the map off', judgeAddress('Zzbrixton Place, Suwanee 30024').status, 'NOT_CHECKED');
  eq('no house number: NEEDS_LOOK', judgeAddress('Zzbrixton Place, Suwanee 30024', HOUSE).reasons.map((r) => r.code), ['NO_STREET_NUMBER']);
  eq('a ZIP outside the table is judged by the map alone', judgeAddress('1 Zzmain St, Nashville, TN 37201', HOUSE).status, 'VERIFIED');
  eq('the card words for a reason with no suggestion', cardWords({ reasons: [{ code: 'NO_ZIP', says: 'There is no ZIP code.' }] }),
    'Check this address: There is no ZIP code.');
  eq('the verified label', judgeAddress('5985 zzchukker ct, cumming 30040', HOUSE).formatted, '5985 zzchukker ct, Cumming, GA 30040');
}

console.log('\n== 2. what the map says ==');
{
  const A = '9 Zzhill Rd, Cumming, GA 30040';
  eq('partial match', judgeAddress(A, { ...HOUSE, partial: true }).reasons.map((r) => r.code), ['PARTIAL_MATCH']);
  eq('street only', judgeAddress(A, { ...HOUSE, precision: 'STREET' }).reasons.map((r) => r.code), ['NOT_A_HOUSE']);
  eq('area only', judgeAddress(A, { ...HOUSE, precision: 'AREA' }).reasons.map((r) => r.code), ['NOT_A_HOUSE']);
  eq('several places', judgeAddress(A, { ...HOUSE, candidates: 2 }).reasons.map((r) => r.code), ['SEVERAL_PLACES']);
  eq('not found', judgeAddress(A, { status: 'NOT_FOUND' }).reasons.map((r) => r.code), ['NOT_FOUND']);
  eq('the map puts it in another ZIP', judgeAddress(A, { ...HOUSE, precision: 'ROOFTOP', zip: '30041' }).reasons.map((r) => r.code), ['ZIP_DIFFERS']);
  eq('rooftop and range-interpolated are houses', ['ROOFTOP', 'RANGE'].map((p) => judgeAddress(A, { ...HOUSE, precision: p }).status), ['VERIFIED', 'VERIFIED']);

  const routes = (dest, legs) => ({ routes: legs ? [{ legs: [{ endLocation: { latLng: { latitude: 34.1, longitude: -84.2 } } }] }] : [],
    geocodingResults: { destination: dest } });
  eq('Routes: a street address is a house', interpretRoutesGeocode(routes({ type: ['premise', 'street_address'], placeId: 'p1' }, true)).precision, 'ADDRESS');
  const loc = interpretRoutesGeocode(routes({ type: ['locality', 'political'], partialMatch: true, placeId: 'p2' }, true));
  eq('Routes: an invented street resolves to the town, partial (seen live 2026-10-23)', [loc.precision, loc.partial], ['AREA', true]);
  eq('Routes: an error is an error, never a pin', interpretRoutesGeocode({ error: { status: 'PERMISSION_DENIED' } }).status, 'ERROR');
  const gapi = interpretGeocodingApi({ status: 'OK', results: [{ formatted_address: '795 Maple Hollow Rd, Roswell, GA 30076, USA',
    geometry: { location: { lat: 34.06, lng: -84.33 }, location_type: 'ROOFTOP' }, place_id: 'g1', types: ['street_address'],
    address_components: [{ long_name: 'Roswell', types: ['locality'] }, { long_name: '30076', types: ['postal_code'] }] }] });
  eq('Geocoding API: rooftop, town and ZIP read', [gapi.precision, gapi.town, gapi.zip], ['ROOFTOP', 'Roswell', '30076']);
  eq('Geocoding API: no ZIP typed, so the formatted address is suggested',
    judgeAddress('795 Maple Hollow Rd, Roswell', gapi).suggested, '795 Maple Hollow Rd, Roswell, GA 30076');

  /* One request per distinct address, ever. */
  const { db } = freshDb();
  let n = 0;
  const geocoder = { name: 'GOOGLE_ROUTES', lookup: async () => { n++; return { ...HOUSE }; } };
  await lookupAddress(db, geocoder, A); await lookupAddress(db, geocoder, '9 ZZHILL ROAD, Cumming, GA 30040');
  eq('the same address twice (any case, Rd/Road) costs one lookup', n, 1);
  const down = { name: 'GOOGLE_ROUTES', lookup: async () => { throw new Error('timeout'); } };
  eq('a failed lookup is an ERROR, not a pin', (await lookupAddress(db, down, '1 Zznew St, Cumming 30040')).status, 'ERROR');
  eq('the map is off: no geocoder, nothing to spend', geocoderFor({}), null);
  eq('a key without HSF_MAPS_ENABLED: still none', geocoderFor({ HSF_MAPS_API_KEY: 'k' }), null);
  eq('key and flag: Routes by default', geocoderFor({ HSF_MAPS_API_KEY: 'k', HSF_MAPS_ENABLED: 'true' }).name, 'GOOGLE_ROUTES');
  eq('  the Geocoding API only when switched on', geocoderFor({ HSF_MAPS_API_KEY: 'k', HSF_MAPS_ENABLED: 'true', HSF_GEOCODING_API: 'true' }).name, 'GOOGLE_GEOCODING');
  const testReq = new Request('https://x', { headers: { 'X-HSF-Test-Geocoder': 'fixture' } });
  eq('the test map exists only under test controls', [geocoderFor({}, testReq), geocoderFor({ HSF_TEST_CONTROLS: '1' }, testReq).name], [null, 'FIXTURE']);
}

/* ---------- a world: an operator, the bridge, a driver ---------- */
const SECRET = 'bridge-secret-addr';
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 'test-admin', HSF_TEST_CONTROLS: '1' };
const jobs = [];
const mkCtx = (url, { method = 'GET', body, headers = {}, params = {}, auth = 'Bearer test-admin', e = env } = {}) => ({
  request: new Request('https://hsf.test' + url, { method, headers: { Authorization: auth, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined }), env: e, params, waitUntil: (p) => { jobs.push(p); } });
const call = async (fn, url, opts) => {
  const r = await fn(mkCtx(url, opts));
  const data = await r.json().catch(() => null);
  await Promise.allSettled(jobs.splice(0));
  return { status: r.status, data };
};
const order = (id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const DAY = addDays(businessToday(), 1);
let rowNo = 700;
const web = (v, headers = {}, e = env) => call(bridgePost, '/api/intake/bridge', { method: 'POST', auth: 'Bearer ' + SECRET, headers, e,
  body: { source_id: 'SOURCE_A', spreadsheet_id: 'sheet_addr', sheet_name: 'Orders', rows: [{ row_number: ++rowNo, values: {
    'Submitted At': '2026-10-23', 'Status': 'new', 'Customer Name': v.name, 'Phone': v.phone, 'Email': '', 'Delivery Address': v.address,
    'Stacking': 'Stack neatly', 'Line Items': '1x Junior', 'Subtotal': '', 'Discount': '', 'Total': '', 'Preferred Delivery Date': DAY,
    'Order Notes': '' } }] } });
const newId = (res) => ((res.data && res.data.results) || [])[0] && res.data.results[0].order_id;

console.log('\n== 3. intake never fails when the map is down, and spends nothing when it is off ==');
let downId, offId;
{
  fetchCalls = 0;
  const off = await web({ name: 'Avery Zzoff', phone: '(555) 010-0101', address: '14 Zzbirch Hollow Rd, Cumming, GA 30040' });
  offId = newId(off);
  ok('map off: the website order is created', off.status === 200 && !!offId, off.data);
  eq('  NOT_CHECKED, nothing fetched', [order(offId).address_status, fetchCalls], ['NOT_CHECKED', 0]);
  const offWrong = await web({ name: 'Blake Zzoff', phone: '(555) 010-0102', address: '22 Zzcedar Ct, Cumming, 30076' });
  eq('map off: a wrong town is still caught by the ZIP table', order(newId(offWrong)).address_status, 'NEEDS_LOOK');

  const down = await web({ name: 'Casey Zzdown', phone: '(555) 010-0103', address: '30 Zzpine Way, Cumming, GA 30041' }, { 'X-HSF-Test-Geocoder': 'down' });
  downId = newId(down);
  ok('map down: the website order is created anyway', down.status === 200 && !!downId, down.data);
  eq('  NOT_CHECKED (checked again later)', order(downId).address_status, 'NOT_CHECKED');

  /* A LIVE map whose every request throws (network down): the real Google path, the real failure. */
  const live = { ...env, HSF_MAPS_API_KEY: 'test-key', HSF_MAPS_ENABLED: 'true' };
  const liveDown = await web({ name: 'Drew Zzlive', phone: '(555) 010-0104', address: '41 Zzoak Ln, Cumming, GA 30040' }, {}, live);
  ok('live map, network down: the order is created', liveDown.status === 200 && !!newId(liveDown), liveDown.data);
  eq('  NOT_CHECKED with the provider named', [order(newId(liveDown)).address_status, order(newId(liveDown)).address_provider], ['NOT_CHECKED', 'GOOGLE_ROUTES']);

  const hand = await call(ordersPost, '/api/operator/orders', { method: 'POST', headers: { 'X-HSF-Test-Geocoder': 'down' },
    body: { customer_name: 'Emery Zzhand', phone: '(555) 010-0105', address: '55 Zzelm St, Cumming, 30076', package: 'JUNIOR',
      source_type: 'PHONE', requested_date: DAY } });
  const handId = hand.data && (hand.data.order_id || (hand.data.order && hand.data.order.id));
  ok('by hand, map down: created', hand.status === 200 && !!handId, hand.data);
  eq('  and the wrong town is NEEDS_LOOK', handId && order(handId).address_status, 'NEEDS_LOOK');
}

console.log('\n== 4. intake with a working map ==');
let goodId, wrongId;
const FIX = { 'X-HSF-Test-Geocoder': 'fixture' };
{
  goodId = newId(await web({ name: 'Finley Zzgood', phone: '(555) 010-0106', address: '7 Zzwillow Rd, Roswell, GA 30076' }, FIX));
  const g = order(goodId);
  eq('a correct address is VERIFIED', g.address_status, 'VERIFIED');
  ok('  with its point on the order', typeof g.geocode_lat === 'number' && typeof g.geocode_lng === 'number' && g.geocode_status === 'OK', g);
  eq('  and its label', g.address_formatted, '7 Zzwillow Rd, Roswell, GA 30076');
  wrongId = newId(await web({ name: 'Gray Zzwrong', phone: '(555) 010-0107', address: '795 Zzgable Ridge Rd, Cumming, 30076' }, FIX));
  const w = order(wrongId);
  eq('the Friday case is NEEDS_LOOK', [w.address_status, w.address_suggested], ['NEEDS_LOOK', '795 Zzgable Ridge Rd, Roswell, GA 30076']);
  ok('  the suggestion was looked up too (USE THIS lands on VERIFIED)', typeof w.address_suggested_lat === 'number', w);
  ok('  and no point is written for the wrong text', w.geocode_lat === null, w);
}

console.log('\n== 5. the Operator: TODAY card, order sheet, USE THIS, KEEP AS TYPED, backfill ==');
{
  await deriveObligations(db);
  const card = raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'ADDRESS_CHECK' AND entity_id = ? AND completed_at IS NULL`).get(wrongId);
  ok('a TODAY card for the NEEDS_LOOK order', !!card, card);
  ok('  in the card\'s words', card && /Check this address: typed Cumming, but 30076 is Roswell\. Use 795 Zzgable Ridge Rd, Roswell, GA 30076\?/.test(card.summary), card && card.summary);
  eq('  none for a verified order', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'ADDRESS_CHECK' AND entity_id = ?`).get(goodId).n, 0);

  const sheet = await call(orderGet, '/api/operator/orders/' + wrongId, { params: { orderId: wrongId } });
  eq('the order sheet says it', [sheet.data.address_check.status, sheet.data.address_check.suggested],
    ['NEEDS_LOOK', '795 Zzgable Ridge Rd, Roswell, GA 30076']);

  const stale = await call(addressPost, '/api/operator/orders/' + wrongId + '/address', { method: 'POST', params: { orderId: wrongId },
    body: { decision: 'USE_SUGGESTED', typed: 'something else' } });
  eq('a card about another text changes nothing', [stale.status, order(wrongId).address], [409, '795 Zzgable Ridge Rd, Cumming, 30076']);

  const use = await call(addressPost, '/api/operator/orders/' + wrongId + '/address', { method: 'POST', params: { orderId: wrongId }, headers: FIX,
    body: { decision: 'USE_SUGGESTED', typed: '795 Zzgable Ridge Rd, Cumming, 30076' } });
  eq('USE THIS: 200', use.status, 200);
  const after = order(wrongId);
  eq('  the order now has the suggested address, VERIFIED', [after.address, after.address_status], ['795 Zzgable Ridge Rd, Roswell, GA 30076', 'VERIFIED']);
  ok('  with its point', typeof after.geocode_lat === 'number', after);
  ok('  recorded as an ordinary edit (order_changes)', raw.prepare(`SELECT COUNT(*) AS n FROM order_changes WHERE order_id = ? AND field = 'address'`).get(wrongId).n === 1);
  await deriveObligations(db);
  eq('  and the card closed', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'ADDRESS_CHECK' AND entity_id = ? AND completed_at IS NULL`).get(wrongId).n, 0);

  /* USE THIS while the map cannot be asked: the suggestion's own point (found with the card) stands. */
  const mid = newId(await web({ name: 'Harper Zzmid', phone: '(555) 010-0108', address: '12 Zzaspen Dr, Cumming 30115' }, FIX));
  const use2 = await call(addressPost, '/api/operator/orders/' + mid + '/address', { method: 'POST', params: { orderId: mid },
    body: { decision: 'USE_SUGGESTED', typed: '12 Zzaspen Dr, Cumming 30115' } });
  eq('USE THIS with the map off: VERIFIED on the suggestion\'s point', [use2.status, order(mid).address, order(mid).address_status],
    [200, '12 Zzaspen Dr, Canton, GA 30115', 'VERIFIED']);

  const keepId = newId(await web({ name: 'Indy Zzkeep', phone: '(555) 010-0109', address: '3 Zzlaurel Ct, Cumming, 30518' }, FIX));
  const keep = await call(addressPost, '/api/operator/orders/' + keepId + '/address', { method: 'POST', params: { orderId: keepId },
    body: { decision: 'KEEP_AS_TYPED', typed: '3 Zzlaurel Ct, Cumming, 30518' } });
  eq('KEEP AS TYPED: KEPT, address unchanged', [keep.status, order(keepId).address_status, order(keepId).address], [200, 'KEPT', '3 Zzlaurel Ct, Cumming, 30518']);
  await checkOrderAddress(env, db, keepId, { request: new Request('https://x', { headers: FIX }) });
  eq('  a later check does not overturn a person\'s answer', order(keepId).address_status, 'KEPT');
  const edit = await call(orderPatch, '/api/operator/orders/' + keepId, { method: 'PATCH', params: { orderId: keepId }, headers: FIX,
    body: { address: '3 Zzlaurel Ct, Buford, GA 30518', expected_revision: order(keepId).revision } });
  eq('an edit checks the new address', [edit.status, edit.data.address_check && edit.data.address_check.status, order(keepId).address_status], [200, 'VERIFIED', 'VERIFIED']);
  const edit2 = await call(orderPatch, '/api/operator/orders/' + keepId, { method: 'PATCH', params: { orderId: keepId },
    body: { address: '3 Zzlaurel Ct, Gainesville, GA 30518', expected_revision: order(keepId).revision } });
  eq('an edit to a wrong town drops the old point', [edit2.data.address_check.status, order(keepId).geocode_lat], ['NEEDS_LOOK', null]);

  /* Old rows: never checked until the backfill. */
  raw.prepare(`UPDATE orders SET address_status = NULL, address_checked_for = NULL WHERE id IN (?, ?)`).run(offId, downId);
  eq('never checked reads NEVER_CHECKED', addressTruthOf(order(offId)).status, 'NEVER_CHECKED');
  const bf = await call(checkPost, '/api/operator/address-check', { method: 'POST', headers: FIX, body: {} });
  ok('the backfill checks them', bf.status === 200 && bf.data.checked >= 2 && order(offId).address_status === 'VERIFIED', bf.data);
  ok('  and lists the ones that need a look, with the suggestion', (bf.data.needs_look || []).some((r) => r.order_id === keepId && r.suggested === '3 Zzlaurel Ct, Buford, GA 30518'), bf.data.needs_look);
  const st = await call(checkGet, '/api/operator/address-check');
  eq('GET reads the same, map named', [st.status, st.data.map, st.data.counts.NEEDS_LOOK >= 1], [200, 'OFF', true]);
}

console.log('\n== 6. the send names it, and is not blocked by it ==');
{
  const look = newId(await web({ name: 'Jules Zzsend', phone: '(555) 010-0110', address: '8 Zzmeadow Ln, Cumming, 30076' }, FIX));
  const ts = '2031-01-01T12:00:00.000Z';
  ins(raw, 'drivers', { id: 'drv_addr', display_name: 'Kai Zzdriver', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  const pf = await preflight(db, { date: DAY, assignments: [{ driver_id: 'drv_addr', stops: [{ order_id: look }] }] });
  const w = (pf.warnings || []).find((x) => x.kind === 'ADDRESS_NEEDS_LOOK');
  ok('ADDRESS_NEEDS_LOOK names the customer and the reason', !!w && /Jules Zzsend \(typed Cumming, but 30076 is Roswell\)/.test(w.what), [pf.warnings, pf.problems]);
  ok('  and it is a warning, never a problem', !(pf.problems || []).some((p) => /ADDRESS/.test(p.kind)), pf.problems);
}

console.log('\n== 7. the driver ==');
{
  const ts = '2031-01-01T12:00:00.000Z';
  const TOKEN = 'tok_addr_' + Math.random().toString(36).slice(2);
  ins(raw, 'driver_devices', { id: 'dev_addr', driver_id: 'drv_addr', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'), active: 1, created_at: ts });
  ins(raw, 'routes', { id: 'rte_addr', route_date: DAY, driver_id: 'drv_addr', status: 'APPROVED', version: 1, approved_at: ts, created_at: ts, updated_at: ts,
    data_mode: 'PRODUCTION', load_count: 1 });
  const stop = (id, oid, seq, frozenAddress) => ins(raw, 'route_stops', { id, route_id: 'rte_addr', order_id: oid, stop_sequence: seq, status: 'PENDING',
    operational_snapshot_json: JSON.stringify({ pkg: 'JUNIOR', service: 'STACKED', items: [{ package: 'JUNIOR', quantity: 1 }], name: order(oid).customer_name,
      address: frozenAddress || order(oid).address, amount_due_cents: 29500, payment_obligation: 'PAYMENT_DUE' }),
    finalized_amount_cents: 29500, finalized_basis: 'APPROVAL:rev1', load_index: 1, load_je: 1, planned_arrival_min: 540 + seq * 40,
    planned_departure_min: 560 + seq * 40, created_at: ts, updated_at: ts });
  stop('stp_addr_1', goodId, 1);
  stop('stp_addr_2', downId, 2);
  /* Approved while the address still said Cumming; corrected by USE THIS afterwards (section 5). */
  stop('stp_addr_3', wrongId, 3, '795 Zzgable Ridge Rd, Cumming, 30076');
  const get = async (qs = '') => {
    const r = await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY + qs,
      { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} });
    return { status: r.status, data: await r.json() };
  };
  const full = await get();
  eq('the route is served', full.status, 200);
  const by = Object.fromEntries(full.data.stops.map((s) => [s.order_id, s]));
  const g = order(goodId);
  eq('a verified stop carries its point and label', by[goodId].nav_point,
    { lat: Number(g.geocode_lat.toFixed(6)), lng: Number(g.geocode_lng.toFixed(6)), label: '7 Zzwillow Rd, Roswell, GA 30076', basis: 'VERIFIED' });
  ok('a stop corrected AFTER approval gets the corrected point live (snapshot still says Cumming)',
    by[wrongId].nav_point && by[wrongId].nav_point.label === '795 Zzgable Ridge Rd, Roswell, GA 30076' && /Cumming/.test(by[wrongId].address), by[wrongId]);
  raw.prepare(`UPDATE orders SET address_status = 'NOT_CHECKED' WHERE id = ?`).run(downId);
  const again = await get('&view=list');
  const d = again.data.stops.find((s) => s.order_id === downId);
  eq('an unverified stop: null (the phone uses the text)', d.nav_point, null);
  const w = again.data.stops.find((s) => s.order_id === wrongId);
  ok('a withheld future stop still carries its point (a place fact)', w.detail_withheld === true && !!w.nav_point && !w.snapshot.name, w);

  const seed = stopSeedFromSnapshot(by[goodId]);
  eq('the phone keeps it as navPoint', seed.navPoint, { lat: by[goodId].nav_point.lat, lng: by[goodId].nav_point.lng, label: '7 Zzwillow Rd, Roswell, GA 30076' });
  eq('  a server without the field: null', navPointSeed({ address: 'x' }), null);
  const held = [{ sharedOrderId: wrongId, sharedStopId: 'stp_addr_3', navPoint: null }];
  eq('a held route picks up a point verified after download, no prompt', [refreshStopNav(held, full.data), !!held[0].navPoint], [1, true]);
  eq('  and once is once', refreshStopNav(held, full.data), 0);

  const u = navUrls({ lat: 34.07413, lng: -84.32196, label: '795 Maple Hollow Rd, Roswell, GA 30076' });
  eq('Apple Maps by point', u.apple, 'https://maps.apple.com/?daddr=34.07413,-84.32196&q=795%20Maple%20Hollow%20Rd%2C%20Roswell%2C%20GA%2030076&dirflg=d');
  eq('Google Maps by point', u.google, 'https://www.google.com/maps/dir/?api=1&destination=34.07413,-84.32196&travelmode=driving&dir_action=navigate');
  eq('Waze by point', u.waze, 'https://waze.com/ul?ll=34.07413,-84.32196&navigate=yes');
  eq('no point: the text, as before', navUrls('1 Zzmain St, Cumming 30040').waze, 'https://waze.com/ul?q=1%20Zzmain%20St%2C%20Cumming%2030040&navigate=yes');

  /* The phone's own three builders: the same formats (the app is a closed IIFE, so the source is read). */
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('app.js: Apple Maps daddr=lat,lng&q=label', /'https:\/\/maps\.apple\.com\/\?daddr=' \+ navLL\(pt\) \+ '&q=' \+ encodeURIComponent/.test(app));
  ok('app.js: Google destination=lat,lng', /destination=' \+ \(pt \? navLL\(pt\)/.test(app));
  ok('app.js: Waze ll=lat,lng&navigate=yes', /'https:\/\/waze\.com\/ul\?ll=' \+ navLL\(pt\) \+ '&navigate=yes'/.test(app));
  /* driver-flow-next-1: the arrival-time page passes the button's style as a second argument (his map app is the one big
     button until a time is in). */
  /* driver-undo-1: and the customer card under every open stop page (the third). */
  ok('app.js: both stop pages and the customer card navigate by stopDest', (app.match(/navButtonsHtml\(stopDest\(s, addr\)[,)]/g) || []).length === 3 &&
    !/navButtonsHtml\((?!stopDest)[a-zA-Z]/.test(app.slice(app.indexOf('function rdContactCardHtml'), app.indexOf('function rememberTap'))));
  ok('app.js: the verified address is shown big on the stop', /data-verified-addr="1"/.test(app));
}

console.log('\n== 8. migration and labels ==');
{
  const files = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  eq('0110, then only wood-type-1\'s 0111, wood-at-barn-1\'s 0112, quo-send-1\'s 0113, order-photos-1\'s 0114, route-change-notice-1\'s 0115, extra-work-hourly-1\'s 0116, split-order-1\'s 0117, on-time-1\'s 0118, maps-cost-1\'s 0119, no-idle-1\'s 0120, live-dispatch-1\'s 0121, day-recovery-1\'s 0124, price-photo-1\'s 0125 and rev365-1\'s 0127, barn-checkin-1\'s 0128, move-stop-1\'s 0129, split-pay-1\'s 0130 (0109 is access-notes-1, 0122 wood-from-order-1, 0126 clock-in-1, none on this base)', files.slice(-18), ['0110_address_truth.sql', '0111_wood_type.sql', '0112_wood_at_barn.sql', '0113_quo_messaging.sql', '0114_order_photos.sql', '0115_route_change_stops.sql', '0116_order_extra_work.sql', '0117_order_split_parts.sql', '0118_driver_time_reports.sql', '0119_maps_cost.sql', '0120_order_time_windows.sql', '0121_live_dispatch.sql', '0124_day_recovery.sql', '0125_stack_photos.sql', '0127_revenue_history.sql', '0128_barn_checkin.sql', '0129_stop_moves.sql', '0130_payment_parts.sql']);
  const mig = readFileSync(join(ROOT, 'migrations/0110_address_truth.sql'), 'utf8').replace(/--.*$/gm, '');
  ok('  additive only (no DROP, no UPDATE)', !/\bDROP\s|\bUPDATE\s/i.test(mig));
  ok('Operator 5.0H.186.0 (planner-fit-1, order-photos-1 and rc-1103 follow), driver-scorecard-1, lyle-texts-1, new-order-push-1, senior-3-1', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(readFileSync(join(ROOT, 'operator/operator.js'), 'utf8')));
  ok('Driver 4.51.0 / hsf-driver-v128 (wood-type-1, wood-at-barn-1, hotfix-stop-card-1, route-merge-fix-1, driver-flow-next-1, pay-wood-1, wood-early-1, cash-first-1, order-photos-1 and wood-160-1 follow)', /Driver build 4\.51\.0 \/ hsf-driver-v128/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
