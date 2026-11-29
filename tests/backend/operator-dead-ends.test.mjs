/* DEAD-END CARDS: THE SERVER SENDS WHAT THE BUTTON NEEDS (operator-dead-ends-1; Operator 5.0H.106.6).

   The browser suite (operator-dead-ends.browser.mjs) draws the cards in the server's shapes. This
   proves the server really sends those fields, on a real draft route for a far-future day:

     DRIVER_NOT_PAIRED / DRIVER_FIRST_ROUTES carry the driver (DRIVER_FIRST_ROUTES replaced
                                             DRIVER_NOT_TRAINED, owner 2026-10-17: training never blocks)
     AVAILABILITY_GAP                        carries the day (route_date)
     OBLIGATION_APPROVE_ROUTE                carries the day (route_date), read from the obligation's sentence

   Synthetic data only. Every name is prefixed ZZ. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const req = async (path, { method, body } = {}) => {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await req('/api/health')).status !== 200) {
  console.log('NOT RUN — no server at ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9873, count: 1 });

const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Deadend Server ' + stamp,
  phone: '(555) 017-' + String(1000 + (Number(stamp) % 8999)), training_status: 'NEEDS_TRAINING', driver_tier: 1, issue_device: false } });
const DRV = drv.data.driver_id;
const ord = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'des-' + stamp,
  customer_name: 'ZZ Deadend Server Customer ' + stamp, phone: '(555) 018-' + String(1000 + (Number(stamp) % 8999)),
  address: '532 Invented Deadend Ln, Cumming', service: 'STACKED', requested_date: DAY,
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
const route = await req('/api/operator/routes', { body: { route_date: DAY, driver_id: DRV } });
await req('/api/operator/routes/' + route.data.route.id + '/stops', { body: { stops: [{ order_id: ord.data.order_id, stop_sequence: 1 }] } });

const today = await req('/api/operator/today?date=' + DAY + '&uncut=1');
const cards = (today.data && today.data.needs_you) || [];
const mine = (t) => cards.filter((n) => n.type === t && (!n.driver_id || n.driver_id === DRV));

console.log('\n== a draft route with a new (NEEDS_TRAINING) driver, no phone and nobody asked ==');
{
  const np = mine('DRIVER_NOT_PAIRED')[0], nt = mine('DRIVER_FIRST_ROUTES')[0], gap = cards.find((n) => n.type === 'AVAILABILITY_GAP');
  ok('DRIVER_NOT_PAIRED names the driver', !!np && np.driver_id === DRV, np);
  ok('DRIVER_FIRST_ROUTES names the driver, as a WARN: "First routes: ride-along with Lyle"',
    !!nt && nt.driver_id === DRV && nt.severity === 'WARN' && nt.title === 'First routes: ride-along with Lyle', nt);
  ok('  and nothing says he is not trained', !cards.some((n) => n.type === 'DRIVER_NOT_TRAINED'), cards.map((n) => n.type));
  ok('AVAILABILITY_GAP names the day', !!gap && gap.route_date === DAY, gap);
}
console.log('\n== a draft route for today is an approval card with its day on it ==');
{
  const TODAY = (today.data && today.data.date) || null;
  const drv2 = await req('/api/operator/drivers', { body: { display_name: 'ZZ Deadend Today ' + stamp,
    phone: '(555) 017-' + String(1000 + ((Number(stamp) + 7) % 8999)), training_status: 'READY', driver_tier: 1, issue_device: false } });
  const o2 = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'des2-' + stamp,
    customer_name: 'ZZ Deadend Today Customer ' + stamp, phone: '(555) 018-' + String(1000 + ((Number(stamp) + 9) % 8999)),
    address: '533 Invented Deadend Ln, Cumming', service: 'STACKED', requested_date: TODAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const r2 = await req('/api/operator/routes', { body: { route_date: TODAY, driver_id: drv2.data.driver_id } });
  await req('/api/operator/routes/' + r2.data.route.id + '/stops', { body: { stops: [{ order_id: o2.data.order_id, stop_sequence: 1 }] } });
  const t2 = await req('/api/operator/today?date=' + TODAY + '&uncut=1');
  const approve = ((t2.data && t2.data.needs_you) || []).filter((n) => n.type === 'OBLIGATION_APPROVE_ROUTE' && n.entity_id === r2.data.route.id);
  ok('the draft route raised an approval card', approve.length === 1, approve.length);
  ok('  and it carries the route\u2019s day, though its title was turned into words', approve.length === 1 && approve[0].route_date === TODAY && !/\d{4}-\d{2}-\d{2}/.test(approve[0].title), approve[0]);
}

console.log('\n---------------------------------------------');
console.log(`PASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
