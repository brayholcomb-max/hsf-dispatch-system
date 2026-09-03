/* THE BIGGEST SATURDAY, ON REAL ROADS (5.0H.49C, Part 34).
 *
 * 20 customers at real public addresses across the HSF service area, 8 drivers
 * with mixed trucks, several promised windows, reloads, and one reload moved
 * off the barn. Measures what a person waits through: the plan, the map with
 * real geometry (first look and second look), and what that cost in provider
 * requests. Run against the visual server, which is the only local server that
 * holds the road-data key:
 *
 *   node tests/visual/capture.mjs --only=nothing   (leaves 8799 up? no — use:)
 *   node scripts/peak-map-benchmark.mjs http://127.0.0.1:8799
 *
 * NOT a gate suite on purpose: it makes real Google requests. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ensureServer, stopServer, isUp } from './test-server.mjs';

const PORT = 8799;
const API = process.argv[2] || 'http://127.0.0.1:' + PORT;
const TOKEN = 'local-dev-operator-token-abc123';
const ROOT = new URL('..', import.meta.url).pathname;

let server = null;
if (!(await isUp(PORT))) {
  let key = '';
  try { key = readFileSync(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim(); } catch { key = ''; }
  if (!key) { console.log('NO ROAD KEY at ~/.hsf/routes-key — cannot benchmark real geometry'); process.exit(2); }
  server = { child: null, adopted: false, restarts: [], starts: 0 };
  await ensureServer(server, PORT, 'peak benchmark',
    { persistTo: join(ROOT, 'tests/visual/.visual-state'), logName: 'visual-server.log',
      bindings: { HSF_MAPS_API_KEY: key, HSF_MAPS_ENABLED: 'true' } });
  key = '';
}

const api = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};

const HSF_AREA = [
  '215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115', '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '7735 Main St, Woodstock, GA 30188',
  '6688 Bells Ferry Rd, Woodstock, GA 30189', '600 Brown Industrial Pkwy, Canton, GA 30114',
  '7345 Cumming Hwy, Canton, GA 30115', '90 North St, Canton, GA 30114'
];
const stamp = Date.now();
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const rough = new Date(stamp + 86400000 * (6000 + 16 * RUN_BLOCK));
const day = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000).toISOString().slice(0, 10);
const CAPS = [2.6, 2.2, 1.8, 3.1, 1.4, 2.9, 2.0, 1.6];
const WINDOWS = { 0: '8-10', 4: '9-12', 7: '10-1', 11: '2-4', 15: '1-5', 18: '8-11' };
const NAMES = ['Marla Whitfield','Peter Ellery','Sana Okafor','Tomas Reyn','Iris Kolb','Hugh Vance','Nora Adeyemi','Ravi Sundaram','Elle Barros','Gus Petrakis','Dorothy Lam','Aaron Steed','Bea Torvald','Cyrus Nakamura','Del Farrow','Esme Quill','Finn Oduya','Greta Voss','Hal Brixton','Ines Marlow'];

let seq = 0;
const drivers = [];
for (let i = 0; i < 8; i++) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'Driver ' + String.fromCharCode(65 + i),
    phone: '(555) 71' + i + '-' + String(stamp + (seq++)).slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
  drivers.push(d.data.driver_id);
  await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: CAPS[i], evidence_note: 'Benchmark fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: d.data.driver_id, response: 'YES' } });
}
for (let i = 0; i < 20; i++) {
  await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'pkm-' + stamp + '-' + i,
    customer_name: NAMES[i], phone: '(555) 72' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: HSF_AREA[i % HSF_AREA.length], service: 'STACKED', requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: i % 4 === 0 ? 'JUNIOR' : (i % 4 === 1 ? 'SOPHOMORE' : 'FRESHMAN'), quantity: i % 5 === 0 ? 2 : 1 }],
    ...(WINDOWS[i] ? { time_commitment: WINDOWS[i] } : {}) } });
}

const t0 = Date.now();
const plan = await api('/api/operator/plan?date=' + day);
const planMs = Date.now() - t0;
const rv = plan.data && plan.data.plan && plan.data.plan.route_view;
if (!rv) { console.log('NO PLAN', plan.data && plan.data.reason); process.exit(1); }
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'pkm_' + stamp } });

const m0 = Date.now(); const first = await api('/api/operator/route-map?date=' + day); const firstMs = Date.now() - m0;
const m1 = Date.now(); const second = await api('/api/operator/route-map?date=' + day); const secondMs = Date.now() - m1;

const withReload = first.data.drivers.find((d) => d.legs.some((l) => l.is_reload));
let moveMs = null, third = null, thirdMs = null;
if (withReload) {
  const leg = withReload.legs.find((l) => l.is_reload);
  const r0 = Date.now();
  await api('/api/operator/reload-point', { body: { date: day, driver_id: withReload.driver_id, load_index: leg.load_number,
    location: 'ELSEWHERE', address: HSF_AREA[8], label: 'Veterans Park', confirm: true } });
  moveMs = Date.now() - r0;
  const r1 = Date.now(); third = await api('/api/operator/route-map?date=' + day); thirdMs = Date.now() - r1;
}

const usage = await api('/api/operator/system-status');
const geom = (m) => (m.data.drivers || []).map((d) => ({ driver: d.driver_name, road: d.road.available, sections: d.road.sections, cache: d.road.from_cache, wps: d.waypoint_count }));
console.log('\nPEAK — 20 orders, 8 drivers, real roads');
console.log('  plan runtime            ' + planMs + ' ms   drivers used ' + rv.totals.drivers + '  deliveries ' + rv.totals.deliveries + '  reloads ' + rv.totals.reloads);
console.log('  map first call          ' + firstMs + ' ms   requests ' + first.data.road_geometry.requests_this_call + '   ' + JSON.stringify(geom(first)));
console.log('  map second call         ' + secondMs + ' ms   requests ' + second.data.road_geometry.requests_this_call + '  (cache)');
if (withReload) {
  console.log('  move one reload         ' + moveMs + ' ms');
  console.log('  map after the move      ' + thirdMs + ' ms   requests ' + third.data.road_geometry.requests_this_call + '  (only that driver refetched)');
}
const promised = rv.drivers.flatMap((d) => d.stops).filter((s) => s.committed);
console.log('  promised windows kept   ' + promised.filter((s) => s.keeps_promise).length + '/' + promised.length);
console.log('  road geometry           ' + (first.data.road_geometry.available ? 'every driver' : 'MISSING: ' + first.data.road_geometry.why));
console.log('\nGEOMETRY METER (this database, all time): ' + JSON.stringify((usage.data && usage.data.geometry) || 'n/a'));
if (server) await stopServer(server);
