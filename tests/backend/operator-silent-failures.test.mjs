/* OPERATOR SILENT FAILURES 1 (operator-silent-failures-1; reliability scan 2026-10-07b, sections A and B).
 *
 * The server halves of three findings, held through the real handlers against the real schema in
 * memory (no dev server):
 *
 *   B2  a correction proposal stuck APPLYING. applyStopCorrection reads standards and items outside
 *       its own try, so a thrown read escaped as a 500 and the claim (PROPOSED -> APPLYING) was never
 *       released: the card vanished from GET, the driver's phone stayed "waiting" for ever. It now
 *       releases the claim. An APPROVE on a proposal already REJECTED answers with that status (the
 *       Operator words it; see the browser suite).
 *   B3  a PROBLEM answer on a day-after check-in swallowed a failed service_recovery insert and
 *       answered created:true with an id that pointed at nothing. It now fails honestly, and two
 *       PROBLEM answers make one case.
 *   A1  a part-payment answered `already` with no hint that only part was paid. The answer now says
 *       PARTIAL and what is still owed. (Adding the second payment is NOT done; see the handler.)
 *
 * FAKE DATA ONLY.   node tests/backend/operator-silent-failures.test.mjs */
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import * as proposalsApi from '../../functions/api/operator/correction-proposals.js';
import * as commsApi from '../../functions/api/operator/comms.js';
import * as officeApi from '../../functions/api/operator/back-office.js';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const TS = '2031-05-17T20:00:00.000Z';
const DAY = '2031-05-17';
const TOKEN = 'hsfo_silentfail1'; // under 16 chars after hsfo_: the release gate's secret-scan refuses anything shaped like a real operator token

async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_bray', identity: 'BRAY', device_token_hash: await sha256Hex(TOKEN), active: 1, created_at: TS });
  ins(raw, 'drivers', { id: 'drv_a', display_name: 'Ana Driver', phone: '(555) 010-0111', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'ZZ Silent Customer', canonical_key: 'ord_1', amount_due_cents: 29500,
    order_status: 'COMPLETED', archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', revision: 1, created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0, status: 'COMPLETE',
    finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const call = async (fn, path, body) => {
    const res = await fn({ request: new Request('https://x' + path, body
      ? { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { Authorization: 'Bearer ' + TOKEN } }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, body: j, data: j.data || j, error: j.error || null };
  };
  return { raw, db, call };
}

//@@SECTION B2
/* ======================================================= B2: the proposal claim is never stranded */
console.log('\n== B2: a correction proposal is never left APPLYING ==');
{
  const { raw, call } = await world();
  const proposal = (id, status) => ins(raw, 'order_correction_proposals', {
    id, route_stop_id: 'stp_1', order_id: 'ord_1', driver_id: 'drv_a',
    from_items_json: JSON.stringify([{ package: 'JUNIOR', quantity: 1 }]),
    to_items_json: JSON.stringify([{ package: 'SOPHOMORE', quantity: 1 }]),
    from_summary: '1 Junior', to_summary: '1 Sophomore', reason: 'wrong package at the door',
    expected_revision: 1, status, created_at: TS });
  const statusOf = (id) => raw.prepare(`SELECT status FROM order_correction_proposals WHERE id = ?`).get(id).status;

  proposal('ocp_rejected', 'REJECTED');
  let r = await call(proposalsApi.onRequestPost, '/api/operator/correction-proposals', { proposal_id: 'ocp_rejected', decision: 'APPROVE' });
  ok('1. APPROVE on a proposal that was already REJECTED answers its real status, not a success', r.status === 200 &&
    r.data.already_decided === true && r.data.status === 'REJECTED' && r.data.changed === undefined, r.data);
  eq('   and it stays REJECTED', statusOf('ocp_rejected'), 'REJECTED');

  proposal('ocp_applying', 'APPLYING');
  r = await call(proposalsApi.onRequestPost, '/api/operator/correction-proposals', { proposal_id: 'ocp_applying', decision: 'APPROVE' });
  ok('2. APPROVE on one that is mid-apply answers APPLYING (not approved)', r.status === 200 &&
    r.data.already_decided === true && r.data.status === 'APPLYING', r.data);

  /* THE FAILURE: the reads inside applyStopCorrection throw (the items table cannot be read). */
  proposal('ocp_throws', 'PROPOSED');
  raw.exec('ALTER TABLE order_items RENAME TO order_items_unreadable');
  r = await call(proposalsApi.onRequestPost, '/api/operator/correction-proposals', { proposal_id: 'ocp_throws', decision: 'APPROVE' });
  ok('3. a thrown read during apply is answered as "could not be applied", not an unhandled 500', r.status === 400 &&
    /could not be applied/i.test(r.error && r.error.message), { status: r.status, error: r.error });
  eq('4. THE CLAIM IS RELEASED: the proposal is back to PROPOSED, not stuck APPLYING', statusOf('ocp_throws'), 'PROPOSED');
  const listed = await call(proposalsApi.onRequestGet, '/api/operator/correction-proposals');
  ok('5. and it is still on the list Lyle decides from', (listed.data.proposals || []).some((p) => p.id === 'ocp_throws'), listed.data.count);
  raw.exec('ALTER TABLE order_items_unreadable RENAME TO order_items');
  r = await call(proposalsApi.onRequestPost, '/api/operator/correction-proposals', { proposal_id: 'ocp_throws', decision: 'APPROVE' });
  ok('6. once the read works the same proposal applies normally', r.status === 200 && r.data.status === 'APPROVED' && r.data.changed === true, r.data);
}

//@@END
//@@SECTION B3
/* ======================================================= B3: a PROBLEM answer opens a case or says it did not */
console.log('\n== B3: a PROBLEM answer never claims a case that was not opened ==');
{
  const { raw, call } = await world();
  const cases = () => raw.prepare(`SELECT COUNT(*) AS n FROM service_recovery WHERE original_order_id = 'ord_1'`).get().n;

  raw.exec(`CREATE TRIGGER sab_service_recovery BEFORE INSERT ON service_recovery BEGIN SELECT RAISE(ABORT, 'disk said no'); END;`);
  let r = await call(commsApi.onRequestPost, '/api/operator/comms', { order_id: 'ord_1', outcome: 'PROBLEM' });
  ok('1. the case insert fails: the answer is an error, never created:true', r.status === 500 && r.error &&
    r.error.code === 'CASE_NOT_OPENED' && r.data.created !== true, { status: r.status, body: r.body });
  ok('   it says to try again and not to ask for a review', /Tap PROBLEM again/.test(r.error.message) && /review/.test(r.error.message), r.error);
  eq('   and no case exists', cases(), 0);

  raw.exec('DROP TRIGGER sab_service_recovery');
  r = await call(commsApi.onRequestPost, '/api/operator/comms', { order_id: 'ord_1', outcome: 'PROBLEM' });
  ok('2. with the write working, a case is opened and the id points at it', r.status === 200 && r.data.created === true &&
    !!raw.prepare(`SELECT id FROM service_recovery WHERE id = ?`).get(r.data.service_recovery_id), r.data);
  const firstId = r.data.service_recovery_id;
  r = await call(commsApi.onRequestPost, '/api/operator/comms', { order_id: 'ord_1', outcome: 'PROBLEM' });
  ok('3. saying PROBLEM again is the same case, not a second one', r.status === 200 && r.data.created === false &&
    r.data.service_recovery_id === firstId && cases() === 1, { data: r.data, cases: cases() });
}

//@@END
//@@SECTION A1
/* ======================================================= A1: a part-payment is not "paid" */
console.log('\n== A1: a part-payment answer says only part was paid ==');
{
  const { raw, call } = await world();
  ins(raw, 'employee_work', { id: 'wrk_1', driver_id: 'drv_a', work_date: DAY, minutes: 450, source: 'MANUAL_CONFIRMED',
    evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_1', driver_id: 'drv_a', work_id: 'wrk_1', work_date: DAY, minutes: 450,
    hourly_cents: 1600, base_cents: 12000, owed_cents: 12000, source: 'SYSTEM_DERIVED', status: 'RECORDED',
    data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  const row = () => raw.prepare(`SELECT paid_cents, payment_status FROM employee_compensation WHERE id = 'cmp_1'`).get();

  let r = await call(officeApi.onRequestPost, '/api/operator/back-office',
    { pay: { compensation_id: 'cmp_1', method: 'CASH', amount: '60', reason: 'rest next week' } });
  ok('1. paying $60 of $120 with a reason is recorded as PARTIAL', r.status === 200 && r.data.status === 'PARTIAL' && row().paid_cents === 6000, { data: r.data, row: row() });

  r = await call(officeApi.onRequestPost, '/api/operator/back-office',
    { pay: { compensation_id: 'cmp_1', method: 'CASH', amount: '60', reason: 'the rest' } });
  ok('2. a second pay is answered `already`, and the answer says PARTIAL and $60.00 still owed', r.status === 200 && r.data.already === true &&
    r.data.status === 'PARTIAL' && r.data.still_owed_display === '60.00' && r.data.owed_display === '120.00' && r.data.paid_display === '60.00', r.data);
  ok('3. its note does not say it was paid, and nothing was written', !/already recorded as paid/i.test(r.data.note) && row().paid_cents === 6000, { note: r.data.note, row: row() });

  ins(raw, 'employee_work', { id: 'wrk_2', driver_id: 'drv_a', work_date: '2031-05-10', minutes: 60, source: 'MANUAL_CONFIRMED',
    evidence: 'STATED', status: 'RECORDED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  ins(raw, 'employee_compensation', { id: 'cmp_2', driver_id: 'drv_a', work_id: 'wrk_2', work_date: '2031-05-10', minutes: 60,
    hourly_cents: 1600, base_cents: 1600, owed_cents: 1600, source: 'SYSTEM_DERIVED', status: 'RECORDED',
    data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  await call(officeApi.onRequestPost, '/api/operator/back-office', { pay: { compensation_id: 'cmp_2', method: 'CASH' } });
  r = await call(officeApi.onRequestPost, '/api/operator/back-office', { pay: { compensation_id: 'cmp_2', method: 'CASH' } });
  ok('4. a fully paid row still answers the plain "already recorded as paid" with no PARTIAL claim', r.data.already === true &&
    r.data.status === undefined && /already recorded as paid/i.test(r.data.note), r.data);
}
//@@END

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
