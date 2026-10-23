#!/usr/bin/env node
/* address-check-prod — READ-ONLY: which open production orders would be NEEDS_LOOK (address-truth-1).
 *
 * Reads production the same way scripts/prod-read.mjs does: GET only, one allowlisted path (the orders export),
 * with the Operator token at ~/.hsf/operator-token (never printed). It writes NOTHING to production: no order is
 * changed, no status is stored, no card is raised. It prints what the address check would say.
 *
 *   node scripts/address-check-prod.mjs              the town/ZIP check only (no map, no network beyond the export)
 *   node scripts/address-check-prod.mjs --google     also asks Google, from this Mac, once per open order
 *                                                     (Compute Routes geocodingResults, key ~/.hsf/routes-key; the
 *                                                     server key's Geocoding API is not enabled)
 *   node scripts/address-check-prod.mjs --all        list every open order, not only NEEDS_LOOK
 *   node scripts/address-check-prod.mjs --json       machine-readable
 *
 * Open = NEW / ACKNOWLEDGED / SCHEDULED / ASSIGNED, not archived, production data, dated today or later (or undated).
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { judgeAddress, interpretRoutesGeocode, ROUTES_URL } from '../functions/_lib/address-truth.mjs';
import { businessToday } from '../functions/_lib/business-date.mjs';

const BASE = 'https://sop-20i.pages.dev';
const EXPORT = /^\/api\/operator\/export\?entity=orders&format=json$/;
const args = new Set(process.argv.slice(2));

function secret(file) {
  try { return readFileSync(homedir() + '/.hsf/' + file, 'utf8').replace(/\s/g, ''); }
  catch { throw new Error('No ~/.hsf/' + file + ' on this machine.'); }
}
async function getOrders() {
  const path = '/api/operator/export?entity=orders&format=json';
  if (!EXPORT.test(path)) throw new Error('refused');
  const res = await fetch(BASE + path, { method: 'GET', headers: { Authorization: 'Bearer ' + secret('operator-token') } });
  if (!res.ok) throw new Error('GET export -> HTTP ' + res.status);
  return ((await res.json()) || {}).rows || [];
}
async function google(address, key) {
  const res = await fetch(ROUTES_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.legs.endLocation,geocodingResults' },
    body: JSON.stringify({ origin: { address }, destination: { address }, travelMode: 'DRIVE', regionCode: 'us' })
  });
  return interpretRoutesGeocode(await res.json().catch(() => null));
}

const today = businessToday();
const OPEN = ['NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED'];
const orders = (await getOrders()).filter((o) => !o.archived_at && !Number(o.pre_cutover || 0) &&
  String(o.data_mode || 'PRODUCTION') === 'PRODUCTION' && OPEN.includes(String(o.order_status || '').toUpperCase()) &&
  String(o.address || '').trim() && (!(o.planned_date || o.requested_date) || (o.planned_date || o.requested_date) >= today));
orders.sort((a, b) => String(a.planned_date || a.requested_date || '9999').localeCompare(String(b.planned_date || b.requested_date || '9999')));

const key = args.has('--google') ? secret('routes-key') : null;
const out = [];
for (const o of orders) {
  const geo = key ? await google(String(o.address).trim(), key).catch((e) => ({ status: 'ERROR', reason: e.message })) : null;
  const v = judgeAddress(String(o.address).trim(), geo && geo.status !== 'ERROR' ? geo : null);
  out.push({ day: o.planned_date || o.requested_date || 'no date', customer: String(o.customer_name || '').trim(),
    order: String(o.id).slice(-6), address: String(o.address).trim(), status: v.status, says: v.says,
    suggested: v.suggested, reasons: v.reasons.map((r) => r.code),
    map: geo ? (geo.status === 'OK' ? geo.precision + (geo.partial ? ' partial' : '') + (geo.lat != null ? ' ' + geo.lat.toFixed(5) + ',' + geo.lng.toFixed(5) : '') : geo.status) : 'not asked' });
}

if (args.has('--json')) { console.log(JSON.stringify({ read_at: new Date().toISOString(), open_orders: out.length, rows: out }, null, 2)); process.exit(0); }
const show = args.has('--all') ? out : out.filter((r) => r.status === 'NEEDS_LOOK');
console.log('ADDRESS CHECK (read-only) · ' + new Date().toISOString() + ' · ' + out.length + ' open orders · ' +
  out.filter((r) => r.status === 'NEEDS_LOOK').length + ' NEEDS_LOOK · map: ' + (key ? 'Google (Routes geocoding)' : 'not asked'));
for (const r of show) {
  console.log('\n' + r.day + '  ' + r.customer + '  (' + r.order + ')  ' + r.status);
  console.log('  typed:     ' + r.address);
  if (r.says) console.log('  says:      ' + r.says);
  if (r.suggested) console.log('  use:       ' + r.suggested);
  console.log('  map:       ' + r.map + '   reasons: ' + (r.reasons.join(', ') || '-'));
}
