/* ONE OPERATOR-EVENTS SYNC PER BURST OF NEW ORDERS (release-e-1, 2026-10-20).
 *
 * An order whose drive needs a decision or could not be measured asks for a sync right away (Lyle hears
 * about a fee before the plan is sent). That call was unthrottled, so a burst of creates started one full
 * sync per order, all overlapping. syncAfterOrderCreate (operator-events.mjs) makes it single-flight and
 * coalesced: one at a time, and creates that arrive meanwhile share ONE more run after it, so every order is
 * still derived right away (notify-fee-needed: the fee alert goes out at once).
 *
 *   PART L  the guard itself, with a counting stand-in for the sync and a fixed clock
 *   PART E  the real endpoint: six creates in a burst start at most one sync (in memory, no server)
 *
 *   node tests/backend/order-sync-burst.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { syncAfterOrderCreate, resetOrderSyncBurstForTest }
  from '../../functions/_lib/operator-events.mjs';
import { onRequestPost as ordersPost } from '../../functions/api/operator/orders.js';

let passes = 0, failures = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });


console.log('\n==== PART L: the guard ====');
{
  const { db } = freshDb();
  resetOrderSyncBurstForTest();
  let started = 0, running = 0, most = 0;
  const gates = [];
  const run = async () => {
    started += 1; running += 1; most = Math.max(most, running);
    await new Promise((r) => gates.push(r));
    running -= 1;
    return { throttled: false };
  };
  const tick = () => new Promise((r) => setTimeout(r, 10));

  /* Ten creates at once, while the first sync is still running. */
  const burst = Array.from({ length: 10 }, () => syncAfterOrderCreate(db, {}, { run }));
  await tick();
  eq('a burst of ten creates starts ONE sync', started, 1);
  gates.shift()();
  await tick();
  eq('  and when it finishes, ONE more covers everything created meanwhile (not nine)', started, 2);
  gates.shift()();
  await Promise.all(burst);
  eq('  never two at once', most, 1);
  eq('  and nothing is left running', running, 0);

  /* Later, a single create (a fee to tell Lyle about) starts its own at once: never held back by a window. */
  const later = syncAfterOrderCreate(db, {}, { run });
  await tick();
  eq('a create after the burst starts one at once', started, 3);
  gates.shift()();
  await later;

  /* A create arriving while the coalesced run is finishing still gets a sync that starts after it. */
  const a = syncAfterOrderCreate(db, {}, { run });
  await tick();
  gates.shift()();
  const b = syncAfterOrderCreate(db, {}, { run });
  await tick();
  ok('  a create at the very end of a run is not dropped', started === 5 || (started === 4 && running === 1), { started, running });
  while (gates.length) gates.shift()();
  await Promise.all([a, b]);
  resetOrderSyncBurstForTest();
}

console.log('\n==== PART E: the real order endpoint ====');
{
  const { raw, db } = freshDb();
  resetOrderSyncBurstForTest();
  const TS = '2031-05-01T12:00:00.000Z';
  ins(raw, 'standards_revisions', { id: 'std_ob', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 }, SOPHOMORE: { count: 150, price: 225 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const TOKEN = 'hsfo_ob_lyle';
  ins(raw, 'operator_devices', { id: 'opd_ob', identity: 'OPERATOR', device_token_hash: await sha256Hex(TOKEN), active: 1, created_at: TS });
  /* Every full sync reads the open feed once with this exact statement; count the reads. */
  let fullSyncs = 0;
  /* And make each sync slow (as a crowded database makes it), so the creates really overlap it. */
  const FEED = /FROM operator_events WHERE resolved_at IS NULL AND source <> 'PROMISE_RISK'/;
  const slow = (stmt) => ({ ...stmt, bind: (...a) => slow(stmt.bind(...a)),
    all: async () => { await new Promise((r) => setTimeout(r, 80)); return stmt.all(); } });
  const counted = { ...db, prepare: (sql) => { if (FEED.test(sql)) { fullSyncs += 1; return slow(db.prepare(sql)); } return db.prepare(sql); } };
  const env = { HSF_DB: counted };
  const bg = [];
  const create = (i) => ordersPost({
    request: new Request('https://x/api/operator/orders', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: JSON.stringify({ source_type: 'MANUAL', source_key: 'ob-' + i, customer_name: 'ZZ Burst ' + i + ' Ordersync',
        phone: '(555) 019-' + String(7100 + i), address: i + ' Invented Burst Rd, Cumming', service: 'STACKED',
        requested_date: '2031-05-17', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] }) }),
    env, params: {}, waitUntil: (p) => bg.push(p) });
  const res = await Promise.all([0, 1, 2, 3, 4, 5].map(create));
  await Promise.allSettled(bg);
  eq('six orders created at once', res.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  /* At most: one immediate sync, one coalesced run for what arrived meanwhile, and the ordinary 15-second
     throttled one. Before this pass: one immediate sync PER create plus the throttled one (7). */
  ok('a burst of six slow-sync creates ran at most three full syncs, not one per order', fullSyncs >= 1 && fullSyncs <= 3, { fullSyncs });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
