/* THE REVIEW LINE BY THE CUSTOMER'S NAME (review-status-1, Driver 4.48.0 / hsf-driver-v125).
 *
 * Owner (Bray) 2026-11-23: "Design the app so drivers know in the app if people have left a review."
 *
 *   1  the decision, pure: REVIEWED for a HIGH answer; NOT_YET only when nothing is even close to the name, the review
 *      list was read, the customer has a full name, and the Google review feed is fresh; null (show nothing) otherwise
 *   2  the loader against the real schema: `searched` and `near_name` per customer, and a failed read is never NOT_YET
 *   3  the driver's route carries review_known, read live and read-only: REVIEWED / NOT_YET / null per stop; a stale or
 *      missing feed turns every NOT_YET into null; a withheld future stop carries nothing; nothing is written
 *   4  the phone seeds and refreshes it (driver-sync reviewKnownSeed)
 *   5  the driver page (the app is a closed IIFE, so its source is read): the line by the name on the stop page and the
 *      customer card, never a button; the review ask itself is the same neutral ask for everyone who has not reviewed
 *
 * No server: an in-memory D1 with every migration applied.   node tests/backend/review-status.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import {
  priorReviewsFor, reviewKnownForDriver, feedIsFresh, reviewFeedFresh, nearNameReview, FEED_FRESH_HOURS, HIGH, LOW
} from '../../functions/_lib/prior-review.mjs';
import { onRequestGet as routeCurrent } from '../../functions/api/driver/route/current.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { stopSeedFromSnapshot, refreshStopLive, reviewKnownSeed } from '../../driver-sync.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { SETTING_KEY } from '../../functions/_lib/google-reviews-feed.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const DAY = addDays(TODAY, 1);
const AGO = (n) => addDays(TODAY, -n);
const NOW = Date.now();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

console.log('\n== 1. the decision, pure ==');
{
  eq('a fresh feed (checked 20 min ago, 300 reviews)', feedIsFresh({ last_success_at: iso(20 * 60e3), review_count: 300 }, NOW), true);
  eq('  checked ' + (FEED_FRESH_HOURS - 1) + ' h ago: still fresh', feedIsFresh({ last_success_at: iso((FEED_FRESH_HOURS - 1) * 3600e3) }, NOW), true);
  eq('  checked ' + FEED_FRESH_HOURS + ' h ago: stale', feedIsFresh({ last_success_at: iso(FEED_FRESH_HOURS * 3600e3) }, NOW), false);
  eq('  never checked (not connected)', feedIsFresh({}, NOW), false);
  eq('  no status at all', feedIsFresh(null, NOW), false);
  eq('  a check stamped an hour in the future: a clock problem, not fresh', feedIsFresh({ last_success_at: iso(-3600e3) }, NOW), false);
  eq('  a profile that answered with 0 reviews: not trusted', feedIsFresh({ last_success_at: iso(60e3), review_count: 0 }, NOW), false);

  const none = { reviewed: false, confidence: null, searched: true, near_name: false };
  eq('HIGH: REVIEWED (fresh feed or not)', [reviewKnownForDriver({ reviewed: true, confidence: HIGH }, { feedFresh: false }),
    reviewKnownForDriver({ reviewed: true, confidence: HIGH }, { feedFresh: true })], ['REVIEWED', 'REVIEWED']);
  eq('nothing found, searched, nothing close, fresh feed: NOT_YET', reviewKnownForDriver(none, { feedFresh: true }), 'NOT_YET');
  eq('  the same with a stale feed: null (HSF does not know)', reviewKnownForDriver(none, { feedFresh: false }), null);
  eq('  the same with no options at all: null', reviewKnownForDriver(none), null);
  eq('  not searched (no name, or the review list never read): null', reviewKnownForDriver({ ...none, searched: false }, { feedFresh: true }), null);
  eq('  a review close to the name (a spouse): null', reviewKnownForDriver({ ...none, near_name: true }, { feedFresh: true }), null);
  eq('  an older loader with no near_name: null', reviewKnownForDriver({ reviewed: false, confidence: null, searched: true }, { feedFresh: true }), null);
  eq('LOW (a weak name match): null, never "No review yet"', reviewKnownForDriver({ reviewed: false, confidence: LOW, searched: true, near_name: true },
    { feedFresh: true }), null);
  eq('no answer at all: null', [reviewKnownForDriver(undefined, { feedFresh: true }), reviewKnownForDriver(null, { feedFresh: true })], [null, null]);

  const rv = (name, day, extra = {}) => ({ reviewer_name: name, review_date: day, ...extra });
  const keys = ['kathryn|zzhiggins'];
  eq('near: a spouse (same last name)', nearNameReview([rv('Robert Zzhiggins', AGO(5))], keys), true);
  eq('near: "Kathryn" alone', nearNameReview([rv('Kathryn', AGO(5))], keys), true);
  eq('near: "K. Zzhiggins"', nearNameReview([rv('K. Zzhiggins', AGO(5))], keys), true);
  eq('not near: somebody else entirely', nearNameReview([rv('Sam Lee', AGO(5))], keys), false);
  eq('not near: anonymous / deleted / dated after the day', [
    nearNameReview([rv('Robert Zzhiggins', AGO(5), { anonymous: true })], keys),
    nearNameReview([rv('Robert Zzhiggins', AGO(5), { deleted: true })], keys),
    nearNameReview([rv('Robert Zzhiggins', addDays(DAY, 2))], keys, { asOf: DAY })], [false, false, false]);
  eq('not near: a same-name review already matched to another household only',
    nearNameReview([rv('Robert Zzhiggins', AGO(5), { matched_phone_keys: ['5550107777'] })], keys, { phone: '555-010-0101' }), false);
  eq('  but matched to this household: near', nearNameReview([rv('Robert Zzhiggins', AGO(5), { matched_phone_keys: ['5550100101'] })], keys,
    { phone: '555-010-0101' }), true);
}

/* ---------- a world: one driver with a paired phone, customers, the review feed's rows ---------- */
const { raw, db } = freshDb();
const ts = new Date(NOW - 86400000).toISOString();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
ins(raw, 'drivers', { id: 'drv_rs', display_name: 'ZZ Reviewline Driver', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_rs', driver_id: 'drv_rs', capacity_evidence: 'ESTIMATED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_rs_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_rs', driver_id: 'drv_rs', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
  active: 1, created_at: ts });

let seq = 0;
const order = (name, phone, extra = {}) => {
  const id = 'ord_rs_' + (++seq);
  ins(raw, 'orders', { id, customer_name: name, phone, address: seq + ' Zzbirch Ln, Cumming, GA 30040', canonical_key: 'ck_rs_' + seq,
    package: 'JUNIOR', service: 'STACKED', order_status: 'NEW', amount_due_cents: 34500, planned_date: DAY, requested_date: DAY,
    created_at: ts, updated_at: ts, ...extra });
  ins(raw, 'order_items', { id: 'oi_rs_' + seq, order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: ts, updated_at: ts });
  return id;
};
const review = (name, day, extra = {}) => {
  const id = 'rvw_rs_' + (++seq);
  ins(raw, 'review_events', { id, source: 'GOOGLE_API', external_id: 'g' + seq, reviewer_name: name, normalized_name: name.toLowerCase(),
    rating: 5, review_date: day, review_date_basis: 'REAL', imported_at: ts,
    raw_json: JSON.stringify({ google: { anonymous: false }, feed: { decision: { kind: 'HISTORY' } } }), ...extra });
  return id;
};
const feed = (value) => {
  raw.prepare(`DELETE FROM operator_settings WHERE key = ?`).run(SETTING_KEY);
  if (value) ins(raw, 'operator_settings', { key: SETTING_KEY, value_json: JSON.stringify(value), updated_at: ts, updated_by: 'GOOGLE_FEED' });
};

const orders = {
  /* her full name on a Google review: REVIEWED */
  higgins: order('Kathryn Zzhiggins', '(555) 010-0222'),
  /* never reviewed, nothing close: NOT_YET */
  fresh: order('Lee Zznewcomb', '(555) 010-0225'),
  /* "Lyle Z." on Google: LOW -> nothing */
  partial: order('Lyle Zzsmith', '(555) 010-0223'),
  /* her husband reviewed under his own name: nothing (never "No review yet") */
  spouse: order('Mary Zzspousal', '(555) 010-0226'),
  /* one word for a name: nothing to look for -> nothing */
  oneword: order('Zzmononym', '(555) 010-0227'),
  /* the order sheet says ALREADY: REVIEWED */
  sheetFlag: order('Tess Zzflagg', '(555) 010-0228', { review_status: 'ALREADY' })
};
review('Kathryn Zzhiggins', AGO(70));
review('Lyle Z.', AGO(40));
review('Hank Zzspousal', AGO(12));
review('Some Otherperson', AGO(3));

console.log('\n== 2. the loader, against the real schema ==');
{
  const all = await priorReviewsFor(db, Object.values(orders).map((id) => raw.prepare('SELECT * FROM orders WHERE id = ?').get(id)), { asOf: DAY });
  const got = (k) => all.get(orders[k]);
  eq('Higgins: HIGH, searched', [got('higgins').confidence, got('higgins').searched], [HIGH, true]);
  eq('Newcomb: nothing found, searched, nothing near', [got('fresh').confidence, got('fresh').searched, got('fresh').near_name], [null, true, false]);
  eq('Smithfix: LOW', got('partial').confidence, LOW);
  eq('Spousal: no match, but a review near the name', [got('spouse').confidence, got('spouse').near_name], [null, true]);
  eq('Mononym: not searched (no first + last name)', [got('oneword').confidence, got('oneword').searched], [null, false]);
  eq('Flagg: HIGH from the order', [got('sheetFlag').confidence, got('sheetFlag').basis], [HIGH, 'ORDER']);
  const down = await priorReviewsFor({ prepare: () => { throw new Error('down'); } }, [{ id: 'x', customer_name: 'Ann Zzdown', phone: '5550100100' }]);
  eq('a failed read: not searched, so never "No review yet"', [down.get('x').searched, reviewKnownForDriver(down.get('x'), { feedFresh: true })], [false, null]);

  feed(null);
  eq('the feed status: missing -> not fresh', await reviewFeedFresh(db, NOW), false);
  feed({ last_success_at: iso(15 * 60e3), review_count: 4 });
  eq('the feed status: checked 15 min ago -> fresh', await reviewFeedFresh(db, NOW), true);
  eq('  an unreadable settings table -> not fresh, never a throw', await reviewFeedFresh({ prepare: () => { throw new Error('down'); } }, NOW), false);
}

console.log('\n== 3. the driver\'s route ==');
{
  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_rs', stops: Object.values(orders).map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
  const get = async (qs = '') => {
    const r = await routeCurrent({ request: new Request('https://hsf.test/api/driver/route/current?date=' + DAY + qs,
      { headers: { Authorization: 'Bearer ' + TOKEN } }), env, params: {}, waitUntil: () => {} });
    return { status: r.status, data: await r.json() };
  };
  const writes = () => raw.prepare(`SELECT (SELECT COUNT(*) FROM review_events) || '|' || (SELECT COUNT(*) FROM review_matches) || '|' ||
    (SELECT COUNT(*) FROM communication_events) || '|' || (SELECT COUNT(*) FROM completion_events) || '|' ||
    (SELECT value_json FROM operator_settings WHERE key = '${SETTING_KEY}') AS w`).get().w;

  feed({ last_success_at: iso(15 * 60e3), review_count: 4 });
  const before = writes();
  const full = await get();
  eq('the route is served', full.status, 200);
  const by = Object.fromEntries(full.data.stops.map((s) => [s.order_id, s]));
  eq('fresh feed: Higgins REVIEWED, Newcomb NOT_YET, Smithfix / Spousal / Mononym null, Flagg REVIEWED',
    ['higgins', 'fresh', 'partial', 'spouse', 'oneword', 'sheetFlag'].map((k) => by[orders[k]].review_known),
    ['REVIEWED', 'NOT_YET', null, null, null, 'REVIEWED']);
  eq('  REVIEWED carries its date in prior_review (sent once)', by[orders.higgins].prior_review && by[orders.higgins].prior_review.review_date, AGO(70));
  eq('  NOT_YET has no prior_review', by[orders.fresh].prior_review, null);
  ok('  every detailed stop has the field (null included)', full.data.stops.filter((s) => !s.detail_withheld).every((s) => 'review_known' in s),
    full.data.stops.map((s) => s.review_known));
  eq('  read-only: no review, match, mark, event or feed status written', writes(), before);

  feed({ last_success_at: iso((FEED_FRESH_HOURS + 2) * 3600e3), review_count: 4 });
  const stale = Object.fromEntries((await get()).data.stops.map((s) => [s.order_id, s]));
  eq('stale feed: Newcomb null (HSF does not know), Higgins still REVIEWED', [stale[orders.fresh].review_known, stale[orders.higgins].review_known],
    [null, 'REVIEWED']);
  feed(null);
  const unconnected = Object.fromEntries((await get()).data.stops.map((s) => [s.order_id, s]));
  eq('no feed at all: Newcomb null', unconnected[orders.fresh].review_known, null);

  feed({ last_success_at: iso(5 * 60e3), review_count: 5 });
  const list = await get('&view=list');
  const withheld = list.data.stops.filter((s) => s.detail_withheld);
  ok('a withheld future stop carries no review_known', withheld.length > 0 && withheld.every((s) => s.review_known === undefined),
    withheld.map((s) => s.review_known));

  console.log('\n== 4. the phone ==');
  const seed = stopSeedFromSnapshot(by[orders.fresh]);
  eq('the phone keeps it as reviewKnown', seed.reviewKnown, 'NOT_YET');
  eq('  REVIEWED is seeded too', stopSeedFromSnapshot(by[orders.higgins]).reviewKnown, 'REVIEWED');
  eq('  an older server (no field): null', reviewKnownSeed({ snapshot: {} }), null);
  eq('  anything else: null', [reviewKnownSeed({ review_known: 'YES' }), reviewKnownSeed({ review_known: true }), reviewKnownSeed(null)], [null, null, null]);

  /* Lee leaves a review after the route was sent (the feed runs every 15 minutes): the next sync turns the line. */
  const held = [{ sharedOrderId: orders.fresh, sharedStopId: by[orders.fresh].stop_id, priorReview: null, reviewKnown: 'NOT_YET' }];
  const now1 = await get();
  eq('before: nothing to change', refreshStopLive(held, now1.data).changed, 0);
  review('Lee Zznewcomb', TODAY);
  const again = await get();
  const r1 = refreshStopLive(held, again.data);
  eq('a review that reached HSF after the route was sent: "No review yet" becomes "Already left us a Google review"',
    [r1.changed >= 1, held[0].reviewKnown, held[0].priorReview && held[0].priorReview.basis], [true, 'REVIEWED', 'GOOGLE_NAME']);
  eq('  and once is once', refreshStopLive(held, again.data).changed, 0);
}

console.log('\n== 5. the driver page ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'styles.css'), 'utf8');
  ok('the words: "Already left us a Google review", the check mark, "No review yet"',
    /Already left us a Google review ' \+\s*'<span aria-hidden="true">\\u2713<\/span>'/.test(app) && /data-review-known="NOT_YET">No review yet<\/p>/.test(app));
  ok('  and for a reviewer: "Ask for a referral instead."', /<span class="rd-review-hint">Ask for a referral instead\.<\/span>/.test(app));
  ok('the line is by the name on the stop page ("Drive to <name>")',
    /'<h1 class="rd-h1">Drive to ' \+ esc\(s\.name \|\| 'the next stop'\) \+ '<\/h1>',\s*\/\*[^*]*\*\/\s*rdReviewLineHtml\(s\),/.test(app));
  ok('  and under the name on the customer card', /function customerCardHtml\(s\)[\s\S]{0,2200}esc\(s\.service\) \+ '<\/span><\/div>' \+\s*\/\*[^*]*\*\/\s*rdReviewLineHtml\(s\) \+/.test(app));
  const fn = app.slice(app.indexOf('function rdReviewLineHtml'), app.indexOf('function rdReviewLineHtml') + 900);
  ok('the line is text, never a button or a link', fn.length > 100 && !/<button|<a |data-act=/.test(fn), fn.slice(0, 200));
  ok('REVIEWED comes from everything HSF knows (rdKnownReviewed) or what they said at this door; NOT_YET only from the server',
    /function rdReviewKnown\(s\)[\s\S]{0,400}rdKnownReviewed\(s\) \|\| \(s\.result && s\.result\.reviewOutcome === 'ALREADY REVIEWED'\)[\s\S]{0,200}s\.reviewKnown === 'NOT_YET'/.test(app));
  ok('"They say they never left a review" (the match was wrong) shows no line', /if \(s\.flow && s\.flow\.priorReviewWrong\) return null;/.test(app));
  /* OWNER 11/23: "Don't be changing the ask for the review." The card's Review row and the QR sheet are exactly as before. */
  ok('the customer card\'s Review row is unchanged (the order\'s own ASK / ALREADY)',
    /\(s\.reviewStatus === 'ASK' \? 'ASK FOR REVIEW' : \(s\.reviewStatus === 'ALREADY' \? 'ALREADY REVIEWED' : '—'\)\)\]/.test(app));
  ok('the QR sheet is unchanged', /'qt-qrcodes': function \(d\) \{\s*var s = getStop\(d\.id\);\s*var already = s && s\.reviewStatus === 'ALREADY';/.test(app));

  /* NO REVIEW GATING: the review ask does not read the line. Everybody who has not reviewed gets the same ask. */
  const page = app.slice(app.indexOf('function rdReviewPage(s)'), app.indexOf('function rdReviewedThanks(s)'));
  ok('the review step never reads reviewKnown / NOT_YET (the ask is the same for everyone who has not reviewed)',
    page.length > 2000 && !/reviewKnown|NOT_YET|rdReviewKnown/.test(page));
  ok('  the review step still asks for a referral instead when HSF knows (review-ref-1)', /var already = rdKnownReviewed\(s\);/.test(page) &&
    /'<h1 class="rd-h1">Ask ' \+ esc\(who\) \+ ' for a referral<\/h1>'/.test(page));
  ok('  and the neutral rule is still on the ask', /Otherwise, ask everyone the same way\. ' \+\s*'Never ask for stars or for them to mention you\./.test(page));

  ok('styles: the line, its reviewed colour, and the hint', /\.rd-review-line \{/.test(css) && /\.rd-review-line--done \{ color: var\(--ok\); \}/.test(css) &&
    /\.rd-review-hint \{/.test(css));
  ok('Driver 4.51.0 / hsf-driver-v128', /var APP_BUILD = 'Driver build 4\.51\.0'/.test(app) &&
    /self\.HSF_CACHE = 'hsf-driver-v128'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')) &&
    /Driver build 4\.51\.0 \/ hsf-driver-v128/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
