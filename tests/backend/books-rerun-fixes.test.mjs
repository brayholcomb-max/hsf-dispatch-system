/* BOOKS RERUN FIXES (ops-integrity-1; HSF_RT2_private/money/BOOKS_CLOSEOUT_2026-10-07b.md).
 *
 *   B6  A delivery confirmed by hand (past_deliveries) after a late closeout left its stop PENDING with
 *       only a DELIVERED event. findContradictions.deliveredOnly did not exclude past_deliveries (its
 *       sibling pastOpen does), so production's 9/26 order was asked about for ever: TODAY "1 delivery
 *       has no closeout", MONEY one past delivery to confirm, and the stale item fed a $109 link question.
 *   B8  LINK_ENTRY wrote economic_corrections only; it now writes an audit_log row in the same batch
 *       (who, entry, order ids, before / after), and only when the link was actually made.
 *
 * Not here: B4 (UNLINK) and B7 (ledger tip forced to 0 when paid == due).
 *
 * FAKE DATA ONLY.   node tests/backend/books-rerun-fixes.test.mjs */
import { freshDb, ins } from './_memory-db.mjs';
import { findContradictions, historicalQuestions, RECON } from '../../functions/_lib/reconcile.mjs';
import { linkLedgerEntry } from '../../functions/_lib/money-truth.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const TS = '2031-05-20T16:00:00.000Z';

console.log('\n== B6. a late-closed delivery recorded by hand is not asked about again ==');
{
  const { raw, db } = freshDb();
  const D = '2031-05-17', TODAY = '2031-05-24';
  ins(raw, 'drivers', { id: 'drv_l', display_name: 'Lee Driver', phone: '(555) 010-0222', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_l', route_date: D, driver_id: 'drv_l', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  for (const [k, handRecorded] of [['late', true], ['open', false]]) {
    const oid = 'ord_' + k, sid = 'stp_' + k;
    ins(raw, 'orders', { id: oid, customer_name: 'ZZ ' + k, canonical_key: oid, amount_due_cents: 10900, order_status: 'SCHEDULED',
      pre_cutover: 0, data_mode: 'PRODUCTION', planned_date: D, created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: sid, route_id: 'rte_l', order_id: oid, stop_sequence: k === 'late' ? 1 : 2, status: 'PENDING',
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    /* The late closeout: delivered YES, payment UNKNOWN, a DELIVERED event and nothing else. */
    ins(raw, 'completion_events', { event_id: 'ce_' + k, route_stop_id: sid, event_type: 'DELIVERED',
      client_created_at: '2031-05-19T14:00:00.000Z', server_received_at: '2031-05-19T14:00:00.000Z' });
    ins(raw, 'late_closeouts', { id: 'lc_' + k, route_stop_id: sid, order_id: oid, driver_id: 'drv_l', business_date: D,
      confirmed_at: '2031-05-19T14:00:00.000Z', delivered: 'YES', payment_method: 'UNKNOWN', created_at: '2031-05-19T14:00:00.000Z' });
    if (handRecorded) {
      ins(raw, 'past_deliveries', { id: 'pd_' + k, order_id: oid, delivered_on: D, reason: 'Recorded from the Revenue Track',
        recorded_by: 'BRAY', recorded_at: '2031-05-20T13:00:00.000Z' });
      ins(raw, 'revenue_entries', { id: 'rev_' + k, occurred_date: D, amount_cents: 10900, received_cents: 10900, status: 'RECEIVED',
        source_type: 'PAST_DELIVERY', order_id: oid, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    }
  }
  const findings = await findContradictions(db, { today: TODAY });
  const never = findings.filter((f) => f.kind === RECON.DELIVERED_NEVER_COMPLETED).map((f) => f.stop_id);
  eq('the hand-recorded late closeout is no longer a "delivered, never completed" finding', never.includes('stp_late'), false);
  eq('  control: the same shape with no past_deliveries row is still asked about', never.includes('stp_open'), true);
  const asked = JSON.stringify(historicalQuestions(findings));
  ok('  and the historical questions (TODAY / MONEY) do not name the recorded order', !asked.includes('ord_late') && !asked.includes('stp_late'), asked.slice(0, 300));
}

console.log('\n== B8. LINK_ENTRY leaves an audit_log row, once, only when it links ==');
{
  const { raw, db } = freshDb();
  for (const id of ['ord_a', 'ord_b', 'ord_c']) {
    ins(raw, 'orders', { id, customer_name: 'ZZ ' + id, canonical_key: id, order_status: 'COMPLETED', pre_cutover: 0,
      data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  }
  ins(raw, 'revenue_entries', { id: 'rev_lump', occurred_date: '2031-05-17', amount_cents: 21800, received_cents: 21800, status: 'RECEIVED',
    source_type: 'MANUAL', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const audits = () => raw.prepare(`SELECT actor_id, entity_type, entity_id, before_json, after_json FROM audit_log
                                     WHERE action = 'REVENUE_ENTRY_LINKED'`).all();
  const r = await linkLedgerEntry(db, { entryId: 'rev_lump', orderIds: ['ord_b', 'ord_a'], actor: 'BRAY', reason: 'Owner: covers both' });
  eq('the link is made', [r.ok, r.changed], [true, true]);
  const a = audits();
  eq('one audit_log row', a.length, 1);
  eq('  who and which money line', [a[0] && a[0].actor_id, a[0] && a[0].entity_type, a[0] && a[0].entity_id], ['BRAY', 'revenue_entry', 'rev_lump']);
  const after = a[0] ? JSON.parse(a[0].after_json) : {}, before = a[0] ? JSON.parse(a[0].before_json) : {};
  eq('  after: the order ids and the reason', [after.covers_order_ids, after.reason], [['ord_a', 'ord_b'], 'Owner: covers both']);
  eq('  before: nothing covered, and the line it was', [before.covers_order_ids, before.amount_cents], [null, 21800]);
  eq('  beside the economic correction it always wrote', raw.prepare(`SELECT COUNT(*) AS n FROM economic_corrections WHERE revenue_entry_id = 'rev_lump'`).get().n, 1);
  const again = await linkLedgerEntry(db, { entryId: 'rev_lump', orderIds: ['ord_a', 'ord_b'], actor: 'BRAY', reason: 'again' });
  eq('the same link again changes nothing and writes no second row', [again.changed, audits().length], [false, 1]);
  const other = await linkLedgerEntry(db, { entryId: 'rev_lump', orderIds: ['ord_c'], actor: 'BRAY', reason: 'wrong' });
  eq('a refused relink writes nothing', [other.ok, other.code, audits().length], [false, 'ENTRY_ALREADY_LINKED', 1]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
