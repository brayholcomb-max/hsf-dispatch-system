#!/usr/bin/env node
/* prod-read — READ-ONLY view of live production for planning sessions (10/3).
 *
 * WHY. On Friday night every production number reached the planning session as a screenshot. This reads
 * the live system directly, and it cannot write: it only ever sends GET, and only to the paths listed in
 * READ_PATHS, each checked in the code to have no side effect on GET (no INSERT/UPDATE/audit/solve).
 *
 * THE CREDENTIAL IS NOT READ-ONLY. It uses the Operator token at ~/.hsf/operator-token, which has FULL
 * Operator power on the API. HSF has no scoped read-only token. The safety is this wrapper (GET-only,
 * allowlisted paths), not the credential. Never copy the token anywhere else, and never use it with curl
 * for anything but a GET. The token is never printed.
 *
 * NOT ALLOWED HERE: /api/operator/today, /plan, /saturday-preflight, /outreach. Their GETs run the planner
 * or refresh staffing, and those can write (plan artifacts, staffing answers).
 *
 *   node scripts/prod-read.mjs day 2026-10-03       one-screen day truth (no phones, no addresses)
 *   node scripts/prod-read.mjs day 2026-10-03 --names   adds customer last names
 *   node scripts/prod-read.mjs raw <entity>          export rows of one entity as JSON (stdout)
 *   node scripts/prod-read.mjs raw COUNTS            row count of every exported table
 *   node scripts/prod-read.mjs health                /api/health
 *   node scripts/prod-read.mjs revenue-365 [--detail]  past 365 / best 365 revenue and the check against the sheet (rev365-1)
 *   node scripts/prod-read.mjs retention-dry-run 90  what the 90-day raw-location job would summarize and delete (counts only)
 *   node scripts/prod-read.mjs retention-setting     the retention period and holds as stored
 *   node scripts/prod-read.mjs location              which drivers share location Always + Precise from the iPhone app (never a position)
 *   node scripts/prod-read.mjs drives FROM [TO]      per completed stop: real drive minutes / miles vs the plan and the fee
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const BASE = 'https://sop-20i.pages.dev';
const READ_PATHS = [
  /^\/api\/health$/,
  /^\/api\/operator\/export\?entity=[A-Za-z_]+&format=json$/,
  /^\/api\/operator\/roster$/,
  /* location-status-1: SELECT only (location-status.mjs; no audit, no insert, no planner), never a position. */
  /^\/api\/operator\/location-status$/,
  /^\/api\/operator\/crew-intent\?date=\d{4}-\d{2}-\d{2}$/,
  /^\/api\/operator\/route-pins\?date=\d{4}-\d{2}-\d{2}$/,
  /^\/api\/operator\/distance$/,
  /* ops-lane-1: read-only answers about push readiness (booleans; never a key value). */
  /^\/api\/operator\/push-test$/,
  /^\/api\/operator\/notify-rules$/,
  /* location-retention-summarize-1: the retention DRY RUN. Its GET runs the job against a database wrapper that throws on any
     statement that is not a SELECT (location-retention.mjs readOnly), so it cannot summarize, delete or write an audit row.
     Counts only. And the settings, read-only, to read back the retention period. */
  /^\/api\/operator\/location-retention\?days=\d{1,4}$/,
  /^\/api\/operator\/settings$/,
  /* live-track-1: the drive report (drive-report.mjs: SELECT only, pure arithmetic, no Google, no coordinate). */
  /* rev365-1: the 365-day revenue figures and the check against the sheet (revenue-365.js GET: SELECT only, no audit, no
     write; tests/backend/revenue-365 "GET reads only: every table count unchanged"). Customer names only with detail. */
  /^\/api\/operator\/revenue-365(\?detail=1)?$/,
  /^\/api\/operator\/drive-report\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}(&format=csv)?$/
];

function token() {
  try { return readFileSync(homedir() + '/.hsf/operator-token', 'utf8').replace(/\s/g, ''); }
  catch { throw new Error('No ~/.hsf/operator-token on this machine.'); }
}
async function get(path) {
  if (!READ_PATHS.some((re) => re.test(path))) throw new Error('prod-read refuses a path it does not allow: ' + path);
  const res = await fetch(BASE + path, { method: 'GET', headers: { Authorization: 'Bearer ' + token() } });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  return body;
}
const rows = async (entity) => ((await get(`/api/operator/export?entity=${entity}&format=json`)) || {}).rows || [];
const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : '-');
const minHm = (m) => (m == null ? '-' : `${Math.floor(m / 60) % 12 || 12}:${String(Math.round(m % 60)).padStart(2, '0')}${m >= 720 ? 'p' : 'a'}`);
const $ = (c) => (c == null ? '-' : '$' + (c / 100).toFixed(2));

async function day(date, names) {
  const [orders, items, avail, trucks, routes, stops, deps, loads, closes, roster] = await Promise.all([
    rows('orders'), rows('order_items'), rows('driver_availability'), rows('trucks'), rows('routes'),
    rows('route_stops'), rows('route_departures'), rows('route_load_events'), rows('route_day_close'),
    get('/api/operator/roster').then((r) => r.drivers || [])]);
  const nm = Object.fromEntries(roster.map((d) => [d.id, d.display_name.split(' ')[0]]));
  const ord = Object.fromEntries(orders.map((o) => [o.id, o]));
  const label = (o) => o.id.slice(-6) + (names ? ' ' + String(o.customer_name || '').trim().split(/\s+/).slice(-1)[0] : '');
  const its = (id) => items.filter((i) => i.order_id === id).map((i) => `${i.package}${i.quantity > 1 ? '×' + i.quantity : ''}${i.custom_pieces ? '(' + i.custom_pieces + ')' : ''}${i.fill_mode ? ' ' + i.fill_mode : ''}`).join('+');
  const dayOrders = orders.filter((o) => (o.planned_date || o.requested_date) === date && !['CANCELED', 'VOID'].includes(o.order_status));
  console.log(`DAY ${date} · read ${new Date().toISOString()} · ${dayOrders.length} active orders`);
  console.log('\nORDERS (window · status · due · long-distance)');
  for (const o of dayOrders) console.log(`  ${label(o)}  ${its(o.id) || o.package}  ${o.service || ''}  win ${o.time_commitment || o.time_window || '-'}  ${o.order_status}  due ${$(o.amount_due_cents)}${o.distance_state && o.distance_state !== 'LOCAL' ? '  dist ' + o.distance_state + (o.distance_fee_cents ? ' fee ' + $(o.distance_fee_cents) : '') : ''}`);
  console.log('\nDRIVERS (availability · truck · capacity evidence · phone)');
  for (const a of avail.filter((x) => x.delivery_date === date)) {
    const t = trucks.find((x) => x.driver_id === a.driver_id && x.active);
    const r = roster.find((x) => x.id === a.driver_id) || {};
    console.log(`  ${nm[a.driver_id] || a.driver_id.slice(-6)}  ${a.response}  start ${a.requested_start || '-'} end ${a.estimated_end || '-'}${a.end_is_hard ? ' HARD' : ''}  truck ${t ? [t.make, t.model].filter(Boolean).join(' ') || t.id.slice(-6) : 'NONE'} ${t ? (t.capacity_juniors || t.working_capacity_je || t.model_planning_je || '?') + ' JE ' + (t.capacity_evidence || '') : ''}  phones ${r.device_count ?? '?'} seen ${hm(r.last_seen_at)}`);
  }
  console.log('\nROUTES (status · stops in order · planned arrival · stop status)');
  for (const rt of routes.filter((r) => r.route_date === date)) {
    const ss = stops.filter((s) => s.route_id === rt.id).sort((a, b) => (a.load_index || 1) - (b.load_index || 1) || a.stop_sequence - b.stop_sequence);
    console.log(`  ${nm[rt.driver_id] || '?'}  ${rt.status} v${rt.version ?? '-'} approved ${hm(rt.approved_at)}`);
    for (const s of ss) { const o = ord[s.order_id] || { id: s.order_id }; console.log(`     L${s.load_index || 1} ${label(o)}  plan ${minHm(s.planned_arrival_min)}  ${s.status}${s.finalized_amount_cents != null ? '  final ' + $(s.finalized_amount_cents) : ''}`); }
    const d = deps.find((x) => x.route_id === rt.id);
    const le = loads.filter((x) => x.route_id === rt.id).map((x) => `L${x.load_index} ${x.event} ${hm(x.client_created_at || x.created_at)}`);
    const c = closes.find((x) => x.route_id === rt.id);
    console.log(`     departed ${hm(d && d.departed_at)} · ${le.join(' · ') || 'no load events'} · day close ${hm(c && (c.closed_at || c.created_at))}`);
  }
}

const [cmd, arg, flag] = process.argv.slice(2);
try {
  if (cmd === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(arg || '')) await day(arg, flag === '--names');
  else if (cmd === 'location') console.log(JSON.stringify(await get('/api/operator/location-status'), null, 1));
  else if (cmd === 'raw' && /^[A-Za-z_]+$/.test(arg || '')) console.log(JSON.stringify(await get(`/api/operator/export?entity=${arg}&format=json`), null, 1));
  else if (cmd === 'retention-dry-run' && /^\d{1,4}$/.test(arg || '90')) console.log(JSON.stringify(await get(`/api/operator/location-retention?days=${arg || 90}`), null, 1));
  else if (cmd === 'retention-setting') { const r = await get('/api/operator/settings'); console.log(JSON.stringify({ location: r.settings && r.settings.location, location_holds: r.settings && r.settings.location_holds }, null, 1)); }
  else if (cmd === 'revenue-365') console.log(JSON.stringify(await get('/api/operator/revenue-365' + (arg === '--detail' ? '?detail=1' : '')), null, 1));
  else if (cmd === 'health') console.log(JSON.stringify(await get('/api/health')));
  /* live-track-1: real drive minutes / miles per completed stop beside the plan and the fee (JSON). */
  else if (cmd === 'drives' && /^\d{4}-\d{2}-\d{2}$/.test(arg || '')) console.log(JSON.stringify(await get(`/api/operator/drive-report?from=${arg}&to=${/^\d{4}-\d{2}-\d{2}$/.test(flag || '') ? flag : arg}`), null, 1));
  /* ops-lane-1: is the Pages signing key set (true/false), and what the notification ledger says. */
  else if (cmd === 'push') console.log(JSON.stringify(await get('/api/operator/push-test')));
  else if (cmd === 'notify-rules') console.log(JSON.stringify(await get('/api/operator/notify-rules')));
  else { console.log('usage: node scripts/prod-read.mjs day YYYY-MM-DD [--names] | raw <entity> | health | push | notify-rules | retention-dry-run [days] | retention-setting'); process.exit(2); }
} catch (e) { console.error('prod-read: ' + e.message); process.exit(1); }
