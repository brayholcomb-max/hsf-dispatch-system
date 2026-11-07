/* AN ORDINARY DELIVERY IS A REVIEW CANDIDATE; ONLY A SPLIT PART THAT COLLECTED NOTHING IS NOT
 * (maps-cost-1 gate on the combined head, 2026-11-07).
 *
 * split-order-1 added a filter to the three queries that list deliveries a review can belong to:
 *   AND NOT (json_valid(snapshot) AND json_extract(snapshot, '$.visit.split') IN (1, 'true') AND ...)
 * For an ordinary stop '$.visit.split' is NULL, so the whole expression is NULL and NOT NULL drops the
 * row: every normal delivery vanished, review matching found nothing (review-truth 19 red, review-sync,
 * review-feed, preauth-logistics, day-closeout-1010 on the hosted run of 4afa2fad), and no review
 * bonus could ever be paid. The filter is now COALESCEd. This pins the three queries on the real schema.
 *
 *   node tests/backend/review-split-filter.test.mjs      (pure: no server)
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { completedDeliveries } from '../../functions/_lib/review-reevaluate.mjs';
import { deliveriesForReviews } from '../../functions/_lib/review-paste.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const ts = '2030-03-01T12:00:00.000Z';
const { raw, db } = freshDb();
ins(raw, 'drivers', { id: 'd_a', display_name: 'ZZ Ana Reyes', active: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'routes', { id: 'r_a', route_date: '2030-03-02', driver_id: 'd_a', status: 'APPROVED', version: 1, created_at: ts, updated_at: ts });
let n = 0;
const stop = (id, snapshot) => {
  n++;
  ins(raw, 'orders', { id: 'o_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ ' + id, phone: '55501000' + String(n).padStart(2, '0'),
    address: id + ' Zzelm St', package: 'JUNIOR', order_status: 'COMPLETED', requested_date: '2030-03-02', created_at: ts, updated_at: ts });
  ins(raw, 'route_stops', { id: 's_' + id, route_id: 'r_a', order_id: 'o_' + id, stop_sequence: n, status: 'COMPLETE',
    operational_snapshot_json: snapshot, created_at: ts, updated_at: ts });
};
stop('plain_null', null);
stop('plain_empty', '{}');
stop('plain_visit', JSON.stringify({ visit: { index: 1, count: 2, final: false } }));      /* a two-trip order, not a split */
stop('split_payer', JSON.stringify({ visit: { split: true, final: true } }));
stop('split_other', JSON.stringify({ visit: { split: true, final: false } }));

const want = ['o_plain_empty', 'o_plain_null', 'o_plain_visit', 'o_split_payer'];
eq('review-reevaluate: every ordinary delivery is a candidate, and only the split part that collected',
  (await completedDeliveries(db)).map((r) => r.order_id).sort(), want);
eq('review-paste: the same four', (await deliveriesForReviews(db, { sinceDate: '2030-01-01' })).map((r) => r.order_id).sort(), want);
const feed = readFileSync(join(ROOT, 'functions/_lib/google-reviews-feed.mjs'), 'utf8');
ok('google-reviews-feed: the same COALESCEd filter', /AND NOT COALESCE\(json_valid\(s\.operational_snapshot_json\)\s+AND COALESCE\(json_extract\(s\.operational_snapshot_json, '\$\.visit\.split'\), 0\) IN \(1, 'true'\)/.test(feed));
for (const f of ['review-reevaluate', 'review-paste', 'google-reviews-feed']) {
  const src = readFileSync(join(ROOT, 'functions/_lib/' + f + '.mjs'), 'utf8');
  ok('  ' + f + ' has no bare NOT (json_valid ...) left', !/AND NOT \(json_valid/.test(src));
}

console.log('\n' + '-'.repeat(45));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
