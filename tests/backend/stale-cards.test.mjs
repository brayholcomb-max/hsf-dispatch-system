/* STALE HARD CARDS THAT NEVER CLEARED (production 2026-10-22, operator-walkthrough-fixes-1). In memory, every migration.
 *
 *   C1  FOLLOW_UP_UNPAID "Still unpaid: <customer>" stayed after the entry was ADJUSTED with received = amount. The chase
 *       closes once the entry is no longer UNPAID / PARTIAL with something owed; it stays while money is still owed.
 *   C2  ROUTE_REPAIR_NEEDS_APPROVAL "A new plan for 2026-10-22" stayed on a day that was fully delivered. A day whose stops
 *       are all done, or a day before the real business day (whatever day TODAY was read for), is never repaired.
 *   C3  DAY_STAFFING "TRUCK NEEDED FOR REED, Sun 10/25" stayed after Reed's truck was ready: one day is worked out per run,
 *       nearest first, so a nearer day that kept failing or changing took every run. A day whose last attempt failed now
 *       waits behind the others, one failure no longer ends the run, and every run also works out the longest-unanswered
 *       stale day.
 *
 *   node tests/backend/stale-cards.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { refreshStaffing, storedStaffing } from '../../functions/_lib/staffing-refresh.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 700)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = FakeDate;
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  setClock('2031-06-11T16:00:00.000Z');                 // Wednesday noon in Georgia
  const TODAY = '2031-06-11';
  const TS = new Date().toISOString();

  console.log('\n==== C1. an unpaid chase closes when nothing is owed ====');
  {
    const { raw, db } = freshDb();
    ins(raw, 'drivers', { id: 'drv_c1', display_name: 'ZZ Warrick Chase', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'routes', { id: 'rte_c1', route_date: '2031-06-05', driver_id: 'drv_c1', status: 'APPROVED', version: 1, created_at: TS, updated_at: TS });
    for (const [o, s, name] of [['ord_w', 'stp_w', 'Raymond S Willingham'], ['ord_b', 'stp_b', 'Shawn Bansworth'], ['ord_o', 'stp_o', 'Olive Owes']]) {
      ins(raw, 'orders', { id: o, canonical_key: o, customer_name: name, package: 'JUNIOR', service: 'STACKED', order_status: 'COMPLETED',
        amount_due_cents: 88500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
      ins(raw, 'route_stops', { id: s, route_id: 'rte_c1', order_id: o, stop_sequence: 1, status: 'COMPLETE', created_at: TS, updated_at: TS });
      ins(raw, 'revenue_entries', { id: 'rev_' + o, occurred_date: '2031-06-05', amount_cents: 88500, received_cents: 0, status: 'UNPAID',
        source_type: 'APP_DELIVERY', source_ref: 'stop:' + s, route_stop_id: s, order_id: o, customer_name: name,
        data_mode: 'PRODUCTION', created_at: TS, updated_at: TS, created_by: 'test' });
    }
    await deriveObligations(db);
    const open = () => raw.prepare(`SELECT entity_id FROM operator_obligations WHERE type = 'FOLLOW_UP_UNPAID' AND completed_at IS NULL ORDER BY entity_id`).all().map((x) => x.entity_id);
    eq('three deliveries a week old with nothing received: three chases', open(), ['rev_ord_b', 'rev_ord_o', 'rev_ord_w']);
    /* Production: both settled as ADJUSTED with received = amount, nothing outstanding. */
    raw.prepare(`UPDATE revenue_entries SET status = 'ADJUSTED', received_cents = amount_cents WHERE id IN ('rev_ord_w', 'rev_ord_b')`).run();
    await deriveObligations(db);
    eq('ADJUSTED with nothing outstanding: Willingham\'s and Bansworth\'s chases close; Olive still owes', open(), ['rev_ord_o']);
    eq('  saying why', raw.prepare(`SELECT evidence_ref FROM operator_obligations WHERE entity_id = 'rev_ord_w' AND type = 'FOLLOW_UP_UNPAID'`).get().evidence_ref, 'ENTRY_ADJUSTED');
    raw.prepare(`UPDATE revenue_entries SET status = 'RECEIVED', received_cents = amount_cents WHERE id = 'rev_ord_o'`).run();
    await deriveObligations(db);
    eq('paid in full: the last chase closes too', open(), []);
  }

  console.log('\n==== C2. no new plan for a day that is done or behind us ====');
  {
    const { raw, db } = freshDb();
    ins(raw, 'drivers', { id: 'drv_c2', display_name: 'ZZ Jake Repair', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
    const day = (date, stopStatus) => {
      ins(raw, 'routes', { id: 'rte_' + date, route_date: date, driver_id: 'drv_c2', status: 'APPROVED', version: 2, created_at: TS, updated_at: TS });
      ins(raw, 'orders', { id: 'ord_' + date, canonical_key: 'k' + date, customer_name: 'ZZ Repair ' + date, package: 'JUNIOR', service: 'STACKED',
        order_status: 'ASSIGNED', requested_date: date, amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
      ins(raw, 'route_stops', { id: 'stp_' + date, route_id: 'rte_' + date, order_id: 'ord_' + date, stop_sequence: 1, status: stopStatus, created_at: TS, updated_at: TS });
      ins(raw, 'repair_attempts', { id: 'rpa_' + date, delivery_date: date, trigger_kind: 'DRIVER_HOURS_CHANGED', verdict: 'NEEDS_APPROVAL',
        reasons_json: JSON.stringify([{ kind: 'CHANGES_DRIVER', what: 'a customer moves' }]), started_at: TS, finished_at: TS });
    };
    day(TODAY, 'PENDING');                        // under way: a stop still to do
    day('2031-06-12', 'PENDING');                 // tomorrow
    const open = () => raw.prepare(`SELECT entity_id FROM operator_obligations WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND completed_at IS NULL ORDER BY entity_id`).all().map((x) => x.entity_id);
    await deriveObligations(db);
    eq('today with a stop still to do, and tomorrow: both ask', open(), [TODAY, '2031-06-12']);
    raw.prepare(`UPDATE route_stops SET status = 'COMPLETE' WHERE id = ?`).run('stp_' + TODAY);
    await deriveObligations(db);
    eq('every stop delivered today: today\'s card closes, tomorrow\'s stays', open(), ['2031-06-12']);
    /* TODAY read for an earlier VIEW date never brings back a day behind the real business day. */
    raw.prepare(`UPDATE route_stops SET status = 'PENDING' WHERE id = ?`).run('stp_' + TODAY);
    day('2031-06-10', 'PENDING');                  // yesterday, an undone stop left on it
    await deriveObligations(db, { date: '2031-06-08' });
    ok('read for a past view date, yesterday\'s day is never repaired', !open().includes('2031-06-10'), open());
  }

  console.log('\n==== C3. no staffing day is starved by a nearer one ====');
  {
    const { raw, db } = freshDb();
    ins(raw, 'standards_revisions', { id: 'std_c3', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
      packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
      dump_discount_bp: 250, driver_hourly_cents: 1600 });
    const NEAR = '2031-06-13', FAR = '2031-06-15';
    let seq = 0;
    ins(raw, 'drivers', { id: 'drv_reed', display_name: 'ZZ Reed Thomson', active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_reed', driver_id: 'drv_reed', name: '2022 Colorado', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: 2.5, make: 'Chevrolet', model: 'Colorado', created_at: TS, updated_at: TS });
    for (const d of [NEAR, FAR]) {
      ins(raw, 'driver_availability', { id: 'av_c3' + (++seq), driver_id: 'drv_reed', delivery_date: d, response: 'YES',
        requested_start: '08:00', estimated_end: '17:00', end_is_hard: 0, created_at: TS, updated_at: TS });
      ins(raw, 'orders', { id: 'ord_c3' + seq, canonical_key: 'kc3' + seq, customer_name: 'ZZ Staff ' + seq, phone: '(555) 010-03' + (10 + seq),
        address: (100 + seq * 7) + ' Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
        requested_date: d, time_window: '8:00am-6:00pm', amount_due_cents: 29500, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
      ins(raw, 'order_items', { id: 'oi_c3' + seq, order_id: 'ord_c3' + seq, seq: 1, package: 'JUNIOR', quantity: 1, created_at: TS, updated_at: TS });
    }
    const put = (date, v) => raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run('staffing_fp:' + date, JSON.stringify(v), TS);
    /* Production's shape: the nearer day's last attempt FAILED (no answer since); Sunday holds an old answer from before
       Reed's truck was ready, so its fingerprint no longer matches. */
    put(NEAR, { fingerprint: 'stale-near', failed_at: '2031-06-11T15:59:00.000Z', failure: 'solve failed' });
    put(FAR, { fingerprint: 'stale-far', state: 'REQUIRED', computed_at: '2031-06-10T12:00:00.000Z',
      decision: { state: 'REQUIRED', required_more: 1, confirmed: 0, crew_truck_needed: [{ driver_id: 'drv_reed', name: 'ZZ Reed Thomson' }] } });
    const ENV = { HSF_TEST_CONTROLS: '1' };
    const r1 = await refreshStaffing(db, ENV, { today: TODAY, throttle: false, include: [NEAR, FAR] });
    eq('Sunday goes before the nearer day whose last solve failed',
      r1.refreshed.map((x) => x.date), [FAR]);
    const far = await storedStaffing(db, FAR);
    ok('  Sunday\'s answer is fresh now, and no longer asks for Reed\'s truck', far.fresh &&
      !((far.decision && far.decision.crew_truck_needed) || []).some((x) => x.driver_id === 'drv_reed'), far.decision);
    /* One failure no longer ends the run: the nearer day fails once, the run goes on to the next stale day. */
    raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('staffing_refresh_fail_next', '{}', ?, 'test')`).run(TS);
    put(FAR, { fingerprint: 'stale-again', state: 'REQUIRED', computed_at: '2031-06-11T15:00:00.000Z', decision: far.decision });
    put(NEAR, { fingerprint: 'stale-near', computed_at: '2031-06-01T12:00:00.000Z', decision: { state: 'REQUIRED' } });
    const r2 = await refreshStaffing(db, ENV, { today: TODAY, throttle: false, include: [NEAR, FAR] });
    eq('a failed solve is followed by the next stale day in the same run', [r2.failed, r2.refreshed.map((x) => x.date)], [[NEAR], [FAR]]);
    /* A nearer day that is ALWAYS stale (its inputs keep moving) still gets the run first, and the day answered longest
       ago is worked out in the same run: neither waits on the other. */
    put(NEAR, { fingerprint: 'moving', computed_at: '2031-06-11T15:58:00.000Z', decision: { state: 'REQUIRED' } });
    put(FAR, { fingerprint: 'old-again', computed_at: '2031-06-09T12:00:00.000Z', decision: far.decision });
    const r3 = await refreshStaffing(db, ENV, { today: TODAY, throttle: false, include: [NEAR, FAR] });
    eq('the nearest day first, then the longest-unanswered day in the same run', r3.refreshed.map((x) => x.date), [NEAR, FAR]);
  }
}
