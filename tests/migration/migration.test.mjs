/* Pass 5.0H.7 — the migration paths as a counted suite, not ad-hoc shell.

   Two paths, both built from scratch on every run:

     A. CLEAN: an empty database through every migration in order.
     B. REPRESENTATIVE 5.0H.6 UPGRADE: a database taken to 0016, loaded with
        legitimate rows of every kind the pass names — orders, availability on
        multiple dates, drivers, trucks, an approved route with a completed
        stop, an acknowledgment, a review lineage, an in-flight plan artifact,
        a REJECTED and a COMMITTED plan commit — then upgraded by 0017 alone.

   Every behavioural claim the composite authority makes is asserted here
   against the upgraded database: scope separation, refusal-writes-nothing,
   immutability, composite CAS, fail-closed callers.

     node tests/migration/migration.test.mjs */

import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORK = mkdtempSync(join(tmpdir(), 'hsf-mig-'));
const MIGRATIONS = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const sql = (db, q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', db, q], { encoding: 'utf8' }).trim();
const sqlFails = (db, q) => {
  try { execFileSync('sqlite3', ['-cmd', '.timeout 10000', db, q], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); return null; }
  catch (e) { return String(e.stderr || e.message); }
};
const apply = (db, file) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', db],
  { input: '.read ' + join(ROOT, 'migrations', file).replace(/'/g, "''") + '\n', encoding: 'utf8' });

/* ======================= A. CLEAN 0001 → latest ======================= */
console.log('== clean path: every migration in order ==');
const CLEAN = join(WORK, 'clean.db');
let cleanOk = true;
for (const f of MIGRATIONS) {
  try { apply(CLEAN, f); } catch (e) { cleanOk = false; ok('apply ' + f, false, String(e.message).slice(0, 200)); }
}
ok('all ' + MIGRATIONS.length + ' migrations apply to an empty database', cleanOk);
const cleanTables = Number(sql(CLEAN, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"));
const cleanTriggers = Number(sql(CLEAN, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger'"));
ok('tables and triggers exist', cleanTables >= 49 && cleanTriggers >= 30,
  { tables: cleanTables, triggers: cleanTriggers });
ok('the composite tables exist', sql(CLEAN,
  "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('planning_authority','planning_authority_dates')") === '2');

/* ================== B. REPRESENTATIVE 5.0H.6 UPGRADE ================== */
console.log('\n== representative 5.0H.6 upgrade ==');
const UP = join(WORK, 'upgrade.db');
/* The upgrade base is EVERYTHING BUT THE NEWEST migration — hardcoding "not
   0017" broke the moment 0018 existed, because alphabetical order then applied
   0018's item triggers before 0017 created planning_authority_dates. */
const NEWEST = MIGRATIONS[MIGRATIONS.length - 1];
for (const f of MIGRATIONS.filter((m) => m !== NEWEST)) apply(UP, f);

sql(UP, `
INSERT INTO orders (id, canonical_key, customer_name, address, phone, package, service, requested_date, order_status, data_mode, created_at, updated_at)
VALUES ('ord_m1','km1','Mig Customer One','1 Mig St','(555) 300-0001','SOPHOMORE','STACKED','2026-08-22','ACKNOWLEDGED','PRODUCTION','2026-08-01T10:00:00Z','2026-08-01T10:00:00Z'),
       ('ord_m2','km2','Mig Customer Two','2 Mig St','(555) 300-0002','JUNIOR','DUMPED','2026-08-22','ASSIGNED','PRODUCTION','2026-08-01T10:01:00Z','2026-08-01T10:01:00Z'),
       ('ord_m3','km3','Mig Customer Three','3 Mig St','(555) 300-0003','SENIOR','STACKED','2026-08-29','NEW','PRODUCTION','2026-08-01T10:02:00Z','2026-08-01T10:02:00Z');
INSERT INTO communication_events (id, order_id, type, channel, body_text, status, occurred_at, actor_type, actor_id, idempotency_key, created_at)
VALUES ('cme_m1','ord_m1','ACK_SENT','SMS','Hi, thanks for ordering','SENT','2026-08-01T11:00:00Z','OPERATOR','harlan','ack:ord_m1','2026-08-01T11:00:00Z');
INSERT INTO drivers (id, display_name, active, training_status, driver_tier, preferred_group, created_at, updated_at)
VALUES ('drv_m1','Mig Driver',1,'READY',1,1,'2026-07-01T08:00:00Z','2026-07-01T08:00:00Z');
-- 5.0H.13: the 0020 triggers are live on the clean path, so a fixture truck
-- has to satisfy the same contract a real one does: a number needs evidence
-- and a note behind it.
INSERT INTO trucks (id, name, capacity_juniors, capacity_source, capacity_evidence, evidence_note, active, created_at, updated_at)
VALUES ('trk_m1','Mig Truck',6,'MEASURED','OBSERVED','Six observed for the migration fixture',1,'2026-07-01T08:00:00Z','2026-07-01T08:00:00Z');
INSERT INTO driver_availability (id, driver_id, delivery_date, response, created_at, updated_at)
VALUES ('av_m1','drv_m1','2026-08-22','YES','x','x'), ('av_m2','drv_m1','2026-08-29','YES','x','x');
INSERT INTO routes (id, route_date, driver_id, status, approved_at, version, data_mode, created_at, updated_at)
VALUES ('rt_m1','2026-08-22','drv_m1','APPROVED','2026-08-02T12:00:00Z',1,'PRODUCTION','2026-08-02T12:00:00Z','2026-08-02T12:00:00Z');
INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, version, supervised_training, data_mode, created_at, updated_at)
VALUES ('rs_m1','rt_m1','ord_m2',1,'COMPLETE',1,0,'PRODUCTION','2026-08-02T12:00:00Z','2026-08-05T16:00:00Z');
INSERT INTO review_source_rows (id, spreadsheet_id, sheet_name, row_number, row_fingerprint, raw_json, reviewer_name, confirmed_date, lineage_id, lineage_state, first_imported_at, last_seen_at, update_count)
VALUES ('rsr_m1','sheet-real','Reviewed Customers',5,'fpm1','{}','Mig Reviewer','2026-07-15','lin_m1','OK','2026-07-15T10:00:00Z','2026-07-15T10:00:00Z',1);
INSERT INTO plan_artifacts (plan_token, plan_id, delivery_date, source, data_mode, assignments_json, fingerprint, eligible_json, input_hash, plan_revision, created_at, expires_at)
VALUES ('plt_m_inflight','pl_m1','2026-08-22','OPTIMIZER','PRODUCTION','[]','f','[]','h',
        (SELECT revision FROM planning_authority WHERE data_mode='PRODUCTION'),'2026-08-13T12:00:00Z','2036-01-01T00:00:00Z');
INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, committed_state_json, created_at, created_by)
VALUES ('pcm_m1','2026-08-22','pl_m1','h','km-c','COMMITTED','[]','2026-08-02T12:00:00Z','harlan'),
       ('pcm_m2','2026-08-22','pl_m2','h2','km-r','REJECTED',NULL,'2026-08-03T12:00:00Z','harlan');
`);

const counts = (db) => sql(db, `SELECT (SELECT COUNT(*) FROM orders)||'/'||(SELECT COUNT(*) FROM communication_events)||'/'||(SELECT COUNT(*) FROM drivers)||'/'||(SELECT COUNT(*) FROM trucks)||'/'||(SELECT COUNT(*) FROM driver_availability)||'/'||(SELECT COUNT(*) FROM routes)||'/'||(SELECT COUNT(*) FROM route_stops)||'/'||(SELECT COUNT(*) FROM review_source_rows)||'/'||(SELECT COUNT(*) FROM plan_artifacts)||'/'||(SELECT COUNT(*) FROM plan_commits)`);
const before = counts(UP);
apply(UP, NEWEST);
eq('every legitimate row survived 0017', counts(UP), before);
eq('schema converges with the clean build',
  sql(UP, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"), String(cleanTables));
eq('trigger set converges with the clean build',
  sql(UP, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger'"), String(cleanTriggers));

/* ================== C. BEHAVIOUR ON THE UPGRADED DATABASE ================== */
console.log('\n== composite scope, proven on the upgraded database ==');
const G = () => Number(sql(UP, "SELECT revision FROM planning_authority WHERE data_mode='PRODUCTION'"));
const D = (d) => Number(sql(UP, `SELECT COALESCE((SELECT revision FROM planning_authority_dates WHERE delivery_date='${d}' AND data_mode='PRODUCTION'),0)`));

let g0 = G(), a0 = D('2026-08-22'), b0 = D('2026-08-29');
sql(UP, "UPDATE driver_availability SET response='NO' WHERE id='av_m2'");
ok('an availability change for date B moves only date B',
  G() === g0 && D('2026-08-22') === a0 && D('2026-08-29') === b0 + 1,
  { g: G(), a: D('2026-08-22'), b: D('2026-08-29') });

g0 = G(); a0 = D('2026-08-22');
sql(UP, "INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, created_at) VALUES ('pcm_m3','2026-08-22','p','h','km3','REJECTED','x')");
ok('a REJECTED plan commit moves nothing', G() === g0 && D('2026-08-22') === a0);
sql(UP, "INSERT INTO plan_commits (id, delivery_date, plan_id, input_hash, idempotency_key, status, created_at) VALUES ('pcm_m4','2026-08-22','p','h','km4','COMMITTED','x')");
ok('a COMMITTED plan commit moves exactly its date',
  G() === g0 && D('2026-08-22') === a0 + 1);

g0 = G();
sql(UP, "UPDATE orders SET order_status='ACKNOWLEDGED', updated_at='z' WHERE id='ord_m3'");
eq('an acknowledgment moves nothing', G(), g0);
/* 0018: orders are DATE-scoped — a requested-date change advances BOTH the
   old and the new date scope and leaves the global revision alone. */
const oldScope = D('2026-08-29'), newScope = D('2026-09-05');
sql(UP, "UPDATE orders SET requested_date='2026-09-05' WHERE id='ord_m3'");
eq('a requested-date change leaves the global revision alone', G(), g0);
ok('and advances the OLD date scope', D('2026-08-29') === oldScope + 1,
  { was: oldScope, now: D('2026-08-29') });
ok('and the NEW date scope', D('2026-09-05') === newScope + 1,
  { was: newScope, now: D('2026-09-05') });
sql(UP, "UPDATE orders SET expected_home='YES' WHERE id='ord_m3'");
ok('an expected_home change advances its effective date scope (audit finding 1 closed)',
  D('2026-09-05') === newScope + 2, { now: D('2026-09-05') });

ok('UPDATE plan_commits is refused',
  /IMMUTABLE/.test(sqlFails(UP, "UPDATE plan_commits SET status='COMMITTED' WHERE id='pcm_m2'") || ''));
ok('DELETE plan_commits is refused',
  /IMMUTABLE/.test(sqlFails(UP, "DELETE FROM plan_commits WHERE id='pcm_m2'") || ''));
/* A row must exist for the row-level BEFORE DELETE trigger to fire — the
   first version of this assertion "passed" on an empty table by deleting
   nothing, which proves only that zero rows were refused. */
sql(UP, "INSERT INTO standards_revisions (id, rev, packages_json, created_at, active) VALUES ('std_m1', 999, '{}', 'x', 0)");
ok('DELETE standards_revisions is refused',
  /IMMUTABLE/.test(sqlFails(UP, "DELETE FROM standards_revisions WHERE id='std_m1'") || ''));
sql(UP, "INSERT INTO driver_working_confirmations (id, driver_id, delivery_date, confirmed_by, reason, confirmed_at) VALUES ('dwc_m1','drv_m1','2026-08-22','op','r','x')");
ok('UPDATE driver_working_confirmations is refused',
  /IMMUTABLE/.test(sqlFails(UP, "UPDATE driver_working_confirmations SET reason='e' WHERE id='dwc_m1'") || ''));

/* Composite CAS on the upgraded DB. */
const g = G(), dA = D('2026-08-22');
ok('the current pair is accepted',
  sqlFails(UP, `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, expected_date_rev, created_at) VALUES ('cm1','2026-08-22','PRODUCTION',${g},${dA},'x')`) === null);
ok('a stale date component aborts',
  /REPLAN_REQUIRED/.test(sqlFails(UP, `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, expected_date_rev, created_at) VALUES ('cm2','2026-08-22','PRODUCTION',${g},${dA - 1},'x')`) || ''));
ok('a stale global component aborts',
  /REPLAN_REQUIRED/.test(sqlFails(UP, `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, expected_date_rev, created_at) VALUES ('cm3','2026-08-22','PRODUCTION',${g - 1},${D('2026-08-22')},'x')`) || ''));
ok('a caller omitting the date component fails closed',
  /REPLAN_REQUIRED/.test(sqlFails(UP, `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, created_at) VALUES ('cm4','2026-08-22','PRODUCTION',${G()},'x')`) || ''));
ok('a fresh date at revision 0 is approvable',
  sqlFails(UP, `INSERT INTO plan_cas (id, delivery_date, data_mode, expected_rev, expected_date_rev, created_at) VALUES ('cm5','2030-01-01','PRODUCTION',${G()},0,'x')`) === null);

/* The 5.0H.6 in-flight artifact carries no date_revision → its approval path
   sends NULL → fails closed rather than approving against half an assertion. */
eq('the pre-upgrade in-flight artifact has no date component',
  sql(UP, "SELECT date_revision IS NULL FROM plan_artifacts WHERE plan_token='plt_m_inflight'"), '1');

/* ===========================================================================
   PATH C — A REPRESENTATIVE 5.0H.10 PRODUCTION-SHAPED UPGRADE (5.0H.12)

   This is the exact shape of the live database before this release: schema
   through 0018, four real orders, four backfilled item rows, one route, and a
   truck carrying the column default of 1 Junior with no evidence behind it.
   0019 and 0020 are then applied and every one of those rows is checked.

   The truck row is the one that matters: 0020 normalises an UNKNOWN capacity
   to no capacity, which is a DATA change to production, and the report has to
   name it rather than let it happen quietly.
   =========================================================================== */
console.log('\n== path C: a 5.0H.10 production-shaped upgrade ==');
{
  const PC = join(WORK, 'prod-shaped.sqlite');
  for (const f of MIGRATIONS.filter((m) => m <= '0018_z')) apply(PC, f);

  const T = "'2026-08-01T12:00:00Z'";
  sql(PC, `
    INSERT INTO drivers (id, display_name, active, training_status, driver_tier, created_at, updated_at)
      VALUES ('drv_prod_1','Real Driver',1,'READY',1,${T},${T});
    INSERT INTO trucks (id, driver_id, name, capacity_juniors, capacity_source, active, created_at, updated_at)
      VALUES ('trk_prod_1','drv_prod_1','Real truck',1,'ESTIMATE',1,${T},${T});
    INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service,
                        amount_due_cents, order_status, created_at, updated_at)
      VALUES ('ord_p1','k1','ZZ Fixture One','(555) 111-0001','1 Real Rd','JUNIOR','STACKED',29500,'COMPLETED',${T},${T}),
             ('ord_p2','k2','ZZ Fixture Two','(555) 111-0002','2 Real Rd','SOPHOMORE','STACKED',10900,'COMPLETED',${T},${T}),
             ('ord_p3','k3','ZZ Fixture Three','(555) 111-0003','3 Real Rd','JUNIOR','STACKED',59000,'NEW',${T},${T}),
             ('ord_p4','k4','Test','(555) 111-0004','4 Real Rd','FRESHMAN','DUMPED',5900,'NEW',${T},${T});
    INSERT INTO order_items (id, order_id, package, quantity, custom_pieces, seq, created_at, updated_at)
      VALUES ('itm_p1','ord_p1','JUNIOR',1,NULL,1,${T},${T}),
             ('itm_p2','ord_p2','SOPHOMORE',1,NULL,1,${T},${T}),
             ('itm_p3','ord_p3','JUNIOR',2,NULL,1,${T},${T}),
             ('itm_p4','ord_p4','FRESHMAN',1,NULL,1,${T},${T});
    INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
      VALUES ('rte_prod','2026-08-08','drv_prod_1','APPROVED',1,${T},${T});
    INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, version, created_at, updated_at)
      VALUES ('stp_prod','rte_prod','ord_p1',1,'COMPLETED',1,${T},${T});
  `);

  const beforeOrders = sql(PC, 'SELECT COUNT(*) FROM orders');
  const beforeItems = sql(PC, 'SELECT COUNT(*) FROM order_items');
  const beforeNames = sql(PC, "SELECT GROUP_CONCAT(customer_name) FROM (SELECT customer_name FROM orders ORDER BY id)");

  apply(PC, MIGRATIONS.find((m) => m.startsWith('0019')));
  apply(PC, MIGRATIONS.find((m) => m.startsWith('0020')));
  apply(PC, MIGRATIONS.find((m) => m.startsWith('0021')));

  eq('every order survives the upgrade', sql(PC, 'SELECT COUNT(*) FROM orders'), beforeOrders);
  eq('every item row survives', sql(PC, 'SELECT COUNT(*) FROM order_items'), beforeItems);
  eq('the customer names are untouched',
    sql(PC, "SELECT GROUP_CONCAT(customer_name) FROM (SELECT customer_name FROM orders ORDER BY id)"),
    beforeNames);
  eq('the route survives', sql(PC, 'SELECT COUNT(*) FROM routes'), '1');
  eq('and its completed stop', sql(PC, "SELECT status FROM route_stops WHERE id='stp_prod'"), 'COMPLETED');
  eq('the driver identity survives', sql(PC, "SELECT display_name FROM drivers WHERE id='drv_prod_1'"), 'Real Driver');

  eq('every order starts at revision 1', sql(PC, 'SELECT COUNT(*) FROM orders WHERE revision = 1'), beforeOrders);

  /* THE ONE DATA CHANGE, NAMED. */
  eq('the unevidenced truck keeps its row',
    sql(PC, "SELECT COUNT(*) FROM trucks WHERE id='trk_prod_1'"), '1');
  eq('its evidence is UNKNOWN',
    sql(PC, "SELECT capacity_evidence FROM trucks WHERE id='trk_prod_1'"), 'UNKNOWN');
  eq('and its invented capacity of 1 Junior is cleared',
    String(Number(sql(PC, "SELECT capacity_juniors FROM trucks WHERE id='trk_prod_1'"))), '0');

  /* The invariants the two migrations exist to create. */
  const bumped = sqlFails(PC, "UPDATE orders SET notes='x' WHERE id='ord_p3'");
  eq('an ordinary edit is allowed', bumped, null);
  eq('and the revision trigger advanced it',
    sql(PC, "SELECT revision FROM orders WHERE id='ord_p3'"), '2');
  eq('a write that changes nothing material does not advance it',
    (function () { sql(PC, "UPDATE orders SET updated_at='2026-08-02T00:00:00Z' WHERE id='ord_p3'");
      return sql(PC, "SELECT revision FROM orders WHERE id='ord_p3'"); })(), '2');

  ok('a stale CAS is refused',
    !!sqlFails(PC, "INSERT INTO order_cas (id, order_id, expected_revision, created_at) " +
      "VALUES ('oc1','ord_p3',1,'2026-08-02T00:00:00Z')"));
  eq('a current CAS is accepted',
    sqlFails(PC, "INSERT INTO order_cas (id, order_id, expected_revision, created_at) " +
      "VALUES ('oc2','ord_p3',2,'2026-08-02T00:00:00Z')"), null);

  ok('UNKNOWN capacity cannot be given a number',
    !!sqlFails(PC, "UPDATE trucks SET capacity_juniors=4 WHERE id='trk_prod_1'"));
  ok('evidence without a note is refused',
    !!sqlFails(PC, "UPDATE trucks SET capacity_evidence='OBSERVED', capacity_juniors=3 WHERE id='trk_prod_1'"));
  eq('evidence with a number and a note is accepted',
    sqlFails(PC, "UPDATE trucks SET capacity_evidence='OBSERVED', capacity_juniors=3, " +
      "evidence_note='three fit on 9 Aug' WHERE id='trk_prod_1'"), null);

  /* ---- 0021: the description and the readiness contract ---- */
  eq('the truck keeps its description columns',
    sqlFails(PC, "UPDATE trucks SET year='2015', make='Ford', model='F-150' " +
      "WHERE id='trk_prod_1'"), null);
  eq('and the description did not disturb the capacity',
    sql(PC, "SELECT capacity_juniors FROM trucks WHERE id='trk_prod_1'"), '3.0');
  eq('the same-day readiness tables exist',
    sql(PC, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN " +
      "('driver_readiness','readiness_events','equipment_custody','route_departures')"), '4');
  eq('readiness is separate from training status — the driver is still READY',
    sql(PC, "SELECT training_status FROM drivers WHERE id='drv_prod_1'"), 'READY');
  eq('and has no same-day readiness rows yet',
    sql(PC, "SELECT COUNT(*) FROM driver_readiness"), '0');

  eq('a readiness event can be recorded',
    sqlFails(PC, "INSERT INTO readiness_events (id, driver_id, delivery_date, item_key, " +
      "phase, state, actor_type, created_at) VALUES ('re1','drv_prod_1','2026-08-08'," +
      "'FUEL','DEPARTURE','CONFIRMED','DRIVER','2026-08-08T07:00:00Z')"), null);
  ok('but never edited — evidence that can be changed is not evidence',
    !!sqlFails(PC, "UPDATE readiness_events SET state='PENDING' WHERE id='re1'"));
  ok('and never deleted',
    !!sqlFails(PC, "DELETE FROM readiness_events WHERE id='re1'"));

  eq('tips have a home, defaulting to zero',
    sqlFails(PC, "INSERT INTO payment_status (route_stop_id, method, updated_at) " +
      "VALUES ('stp_prod','CASH','2026-08-08T18:00:00Z')"), null);
  eq('and a stop with no tip recorded carries none',
    sql(PC, "SELECT tip_cents FROM payment_status WHERE route_stop_id='stp_prod'"), '0');

  /* Every real row still there after all three migrations. */
  eq('orders survive 0019, 0020 AND 0021', sql(PC, 'SELECT COUNT(*) FROM orders'), beforeOrders);
  eq('items survive', sql(PC, 'SELECT COUNT(*) FROM order_items'), beforeItems);
  eq('and the names are still the real ones',
    sql(PC, "SELECT GROUP_CONCAT(customer_name) FROM (SELECT customer_name FROM orders ORDER BY id)"),
    beforeNames);
}

/* ================== C. 0083 ON TOP OF 0082 (LEGACY LINKAGE 1) ================== */
/* Built as 0082 on os1; renumbered 0083 when rebased onto production fbdbb52, whose 0082 is
   0082_fill_my_space.sql (already applied in production). */
console.log('\n== 0083 applies cleanly on top of 0082, and touches no existing row ==');
{
  const L = join(WORK, 'll1.db');
  const upTo82 = MIGRATIONS.filter((f) => Number(f.slice(0, 4)) <= 82);
  eq('the database is taken to 0082 (production) first', upTo82[upTo82.length - 1], '0082_fill_my_space.sql');
  for (const f of upTo82) apply(L, f);
  /* A representative production-shaped row in every table the import must never touch. */
  sql(L, `INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, amount_due_cents, order_status, created_at, updated_at)
          VALUES ('ord_ll1', 'k_ll1', 'ZZ Mig Person', '(555) 010-0199', '1 Invented Way', 'JUNIOR', 'STACKED', 29500, 'COMPLETED', '2025-10-01', '2025-10-01')`);
  sql(L, `INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, source_type, order_id, created_at, updated_at, tip_cents)
          VALUES ('rev_ll1', '2025-10-04', 29500, 29500, 'RECEIVED', 'MANUAL', 'ord_ll1', '2025-10-04', '2025-10-04', 500)`);
  sql(L, `INSERT INTO contact_consent_events (id, phone_key, scope, action, method, recorded_by, occurred_at, recorded_at)
          VALUES ('cce_ll1', '5550100199', 'MARKETING_TEXT', 'OPT_OUT', 'ZZ', 'ZZ', '2025-10-05', '2025-10-05')`);
  const snap = () => ['orders', 'revenue_entries', 'contact_consent_events', 'reorder_opportunities', 'communication_events', 'audit_log']
    .map((t) => t + '=' + sql(L, 'SELECT COUNT(*) FROM ' + t)).join(' ') + ' ' + sql(L, 'SELECT SUM(amount_cents), SUM(received_cents), SUM(tip_cents) FROM revenue_entries');
  const before = snap();
  let err = null; try { apply(L, '0083_legacy_linkage.sql'); } catch (e) { err = String(e.message).slice(0, 300); }
  ok('0083 applies to a 0082 database', err === null, err);
  eq('it creates the three tables', sql(L, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('legacy_ledger_rows','customer_identities','purchase_evidence_links')"), '3');
  eq('and changes no existing row', snap(), before);
  let again = null; try { apply(L, '0083_legacy_linkage.sql'); } catch (e) { again = String(e.message).slice(0, 300); }
  ok('re-running 0083 is harmless', again === null, again);
  ok('one identity per phone is enforced', sqlFails(L, `INSERT INTO customer_identities (id, phone_key, name_source, surname_missing, evidence_keys, decisions_sha256, decided_by, decided_at, import_batch, provenance, created_at, updated_at)
      VALUES ('cid_a', '5550100199', 'NONE', 1, '[]', 's', 'BRAY', 't', 'b', '{}', 't', 't'), ('cid_b', '5550100199', 'NONE', 1, '[]', 's', 'BRAY', 't', 'b', '{}', 't', 't')`) !== null);
}

/* ================== D. 0090 ON TOP OF 0087 (TIMEKEEPING 1) ================== */
/* Production is at 0083 + 0087; 0084-0086, 0088 and 0089 are reserved by parked branches, so 0090 must apply to a
   database that has 0087 and none of them, add one table, and touch no existing row. */
console.log('\n== 0090 applies cleanly on top of 0087, and touches no existing row ==');
{
  const T = join(WORK, 'timekeep.db');
  const upTo87 = MIGRATIONS.filter((m) => m <= '0087_driver_location_activity.sql');
  for (const f of upTo87) apply(T, f);
  eq('the database is taken to 0087 (production) first', upTo87[upTo87.length - 1], '0087_driver_location_activity.sql');
  const before = sql(T, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'");
  let err = null; try { apply(T, '0090_shift_events.sql'); } catch (e) { err = String(e.message).slice(0, 300); }
  ok('0090 applies to a 0087 database', err === null, err);
  eq('  it adds exactly one table', Number(sql(T, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'")), Number(before) + 1);
  let again = null; try { apply(T, '0090_shift_events.sql'); } catch (e) { again = String(e.message).slice(0, 300); }
  ok('re-running 0090 is harmless', again === null, again);
  sql(T, `INSERT INTO shift_events (id, route_id, driver_id, route_date, business_date, event, occurred_at, source,
    time_basis, evidence, client_key, recorded_at, created_at) VALUES ('sev_1','rte_1','drv_1','2026-10-03','2026-10-03',
    'BARN_RETURN','2026-10-03T18:49:27.780Z','PHONE','PHONE','LOAD_EVENT:RETURNED_TO_BARN:2','k1','2026-10-03T18:49:27.960Z',
    '2026-10-03T18:49:27.960Z')`);
  ok('one fact per route, event and key', sqlFails(T, `INSERT INTO shift_events (id, route_id, driver_id, route_date,
    business_date, event, occurred_at, source, time_basis, evidence, client_key, recorded_at, created_at) VALUES ('sev_2',
    'rte_1','drv_1','2026-10-03','2026-10-03','BARN_RETURN','2026-10-03T18:49:27.780Z','PHONE','PHONE','x','k1',
    '2026-10-03T19:00:00Z','2026-10-03T19:00:00Z')`) !== null);
  ok('a barn return must carry a time', sqlFails(T, `INSERT INTO shift_events (id, route_id, driver_id, route_date,
    business_date, event, occurred_at, source, time_basis, evidence, client_key, recorded_at, created_at) VALUES ('sev_3',
    'rte_1','drv_1','2026-10-03','2026-10-03','BARN_RETURN',NULL,'PHONE','PHONE','x','k3','2026-10-03T19:00:00Z',
    '2026-10-03T19:00:00Z')`) !== null);
  ok('an unknown event is refused', sqlFails(T, `INSERT INTO shift_events (id, route_id, driver_id, route_date,
    business_date, event, occurred_at, source, time_basis, evidence, client_key, recorded_at, created_at) VALUES ('sev_4',
    'rte_1','drv_1','2026-10-03','2026-10-03','LUNCH','2026-10-03T12:00:00Z','PHONE','PHONE','x','k4',
    '2026-10-03T19:00:00Z','2026-10-03T19:00:00Z')`) !== null);
}

/* ================== E. 0089 AFTER 0090 (CUSTOMER MESSAGING 3 ON OPS-INTEGRITY) ================== */
/* ops-integrity-1 can reach production with 0090 while 0089 (customer-messaging) is still parked. wrangler applies
   every migration whose NAME is not yet in d1_migrations, not only names after the newest applied one, so 0089 then
   runs after 0090. It must apply to a 0087 + 0090 database with real shift facts in it, add its one table, change
   no existing row, be harmless twice, and leave the same schema as the clean in-order build. */
console.log('\n== 0089 applies after 0090 (out of name order), and the schema converges ==');
{
  const T = join(WORK, 'msg-after-shift.db');
  for (const f of MIGRATIONS.filter((m) => m <= '0087_driver_location_activity.sql')) apply(T, f);
  apply(T, '0090_shift_events.sql');
  sql(T, `INSERT INTO shift_events (id, route_id, driver_id, route_date, business_date, event, occurred_at, source,
    time_basis, evidence, client_key, recorded_at, created_at) VALUES ('sev_e1','rte_e1','drv_e1','2026-10-03','2026-10-03',
    'BARN_RETURN','2026-10-03T18:49:27.780Z','PHONE','PHONE','LOAD_EVENT:RETURNED_TO_BARN:2','ke1','2026-10-03T18:49:27.960Z',
    '2026-10-03T18:49:27.960Z')`);
  sql(T, `INSERT INTO orders (id, canonical_key, customer_name, address, phone, package, service, requested_date, order_status, data_mode, created_at, updated_at)
    VALUES ('ord_e1','ke1','Mig Customer E','1 Mig St','(555) 300-0091','JUNIOR','STACKED','2026-10-10','NEW','PRODUCTION','2026-10-01T10:00:00Z','2026-10-01T10:00:00Z')`);
  const snap = () => sql(T, "SELECT (SELECT COUNT(*) FROM shift_events)||'/'||(SELECT COUNT(*) FROM orders)||'/'||(SELECT group_concat(id) FROM shift_events)");
  const before = snap();
  const tables = Number(sql(T, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"));
  eq('the database has 0090 and not 0089 first', sql(T, "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('shift_events','customer_message_edits')"), '1');
  let err = null; try { apply(T, '0089_customer_message_edits.sql'); } catch (e) { err = String(e.message).slice(0, 300); }
  ok('0089 applies to a 0087 + 0090 database', err === null, err);
  eq('  it adds exactly one table', Number(sql(T, "SELECT COUNT(*) FROM sqlite_master WHERE type='table'")), tables + 1);
  eq('  and changes no existing row (shift facts, orders)', snap(), before);
  let again = null; try { apply(T, '0089_customer_message_edits.sql'); } catch (e) { again = String(e.message).slice(0, 300); }
  ok('  re-running 0089 is harmless', again === null, again);
  /* Migrations written after 0090 (0092, 0093 ... ) are applied in name order on top, the way a deploy applies them:
     "the same schema as the clean in-order build" is a statement about the whole chain, so it is read at the chain's end. */
  for (const f of MIGRATIONS.filter((m) => m > '0090_shift_events.sql')) apply(T, f);
  const shape = (db) => sql(db, "SELECT group_concat(type || ':' || name, ',') FROM (SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name)");
  const outOfOrder = shape(T), inOrder = shape(CLEAN);
  ok('  the schema is the clean in-order build\'s (' + inOrder.split(',').length + ' tables, indexes and triggers, by name)',
    outOfOrder === inOrder, { only_out_of_order: outOfOrder.split(',').filter((x) => !inOrder.split(',').includes(x)),
      only_in_order: inOrder.split(',').filter((x) => !outOfOrder.split(',').includes(x)) });
  ok('  the edit log is still append-only', sqlFails(T, `INSERT INTO customer_message_edits (id, message_key, type, action, edited_text,
    basis_version, edited_by, edited_at) VALUES ('cme_e1','FOLLOW_UP:ord_e1','FOLLOW_UP','EDIT','Hi','v1','BRAY','2026-10-07T12:00:00Z');
    UPDATE customer_message_edits SET edited_text = 'x' WHERE id = 'cme_e1'`) !== null);
}

rmSync(WORK, { recursive: true, force: true });
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
