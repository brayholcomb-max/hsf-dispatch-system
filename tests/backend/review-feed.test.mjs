/* THE AUTOMATIC GOOGLE REVIEW FEED (review-feed-1, owner 2026-10-21).
 *
 * Google's API is mocked (no network): the token endpoint, accounts.list, locations.list and the v4 reviews list. Every
 * suite runs against the real schema in memory (_memory-db.mjs), the real matcher, the real bonus rule and the real
 * follow-up, and the Operator endpoint is called in-process.
 *
 *   node tests/backend/review-feed.test.mjs
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import {
  syncGoogleReviews, feedStatus, feedConfig, matchFeedReview, listReviews, SOURCE, TOKEN_URL, ACCOUNTS_URL, LOCATIONS_BASE, API_BASE
} from '../../functions/_lib/google-reviews-feed.mjs';
import { deriveObligations, openObligations } from '../../functions/_lib/obligations.mjs';
import { reevaluateMatches } from '../../functions/_lib/review-reevaluate.mjs';
import * as followUp from '../../functions/_lib/customer-follow-up.mjs';
import { run as notifierRun } from '../../workers/notifier/index.mjs';
const feedApi = await import('../../functions/api/operator/review-feed.js');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const NOW = new Date().toISOString();
const T0 = Date.now();
const MIN15 = 15 * 60000;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKENS = { OPERATOR: 'hsfo_test_lyle', BRAY: 'hsfo_test_bray' };
/* Not real secrets: test strings for a mocked Google. */
const ENV = { GBP_CLIENT_ID: 'test-client', GBP_CLIENT_SECRET: 'test-client-pw', GBP_REFRESH_TOKEN: 'test-refresh' };
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(raw, 'operator_devices', { id: 'dev_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: NOW });
  }
  return { raw, db };
}

/* A delivery the way a driver's phone leaves one: order, route, COMPLETE stop and its completion event. */
function delivery(raw, { name, day, driver = 'Silas Fixture', phone = null, address = null }) {
  const n = ++seq, id = 'ord_rf' + n;
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title: null,
    phone: phone || '404-555-01' + String(10 + (n % 80)).padStart(2, '0'), address: address || (n + ' Fixture Ln'), package: 'JUNIOR',
    service: 'STACKED', order_status: 'COMPLETED', requested_date: day, planned_date: day,
    data_mode: 'PRODUCTION', pre_cutover: 0, amount_due_cents: 29500, revision: 1, created_at: NOW, updated_at: NOW });
  const did = 'drv_' + driver.replace(/\W/g, '');
  if (!raw.prepare('SELECT 1 FROM drivers WHERE id = ?').get(did)) ins(raw, 'drivers', { id: did, display_name: driver, active: 1, training_status: 'READY', created_at: NOW });
  const rid = 'rte_' + did + '_' + day;
  if (!raw.prepare('SELECT 1 FROM routes WHERE id = ?').get(rid)) ins(raw, 'routes', { id: rid, route_date: day, driver_id: did, status: 'APPROVED', version: 1, approved_at: NOW, created_at: NOW, updated_at: NOW });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: rid, order_id: id, stop_sequence: n, status: 'COMPLETE', created_at: NOW, updated_at: NOW });
  const at = day + 'T19:00:00.000Z';
  ins(raw, 'completion_events', { event_id: 'cev_' + id, route_stop_id: 'stp_' + id, event_type: 'COMPLETE', event_payload_json: '{}', client_created_at: at, server_received_at: at });
  return { id, stop: 'stp_' + id, driver: did };
}

/* A MOCKED GOOGLE. Two profiles: the unverified service-area one and the verified LLC. Reviews are paged 50 at a time. */
function google() {
  const g = { calls: [], reviews: [], tokenStatus: 200, failReviews: false, failPage2: false };
  g.add = (id, name, stars, createDay, extra = {}) => {
    const t = createDay + 'T16:00:00.000Z';
    const r = { name: 'accounts/111/locations/222/reviews/' + id, reviewId: id, reviewer: { displayName: name },
      starRating: ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'][stars], comment: extra.comment || 'Great wood', createTime: t, updateTime: t, ...extra.g };
    g.reviews.push(r);
    return r;
  };
  g.fetchImpl = async (url, opts = {}) => {
    g.calls.push(String(url));
    const res = (status, body) => ({ status, json: async () => body });
    if (url === TOKEN_URL) {
      const b = new URLSearchParams(opts.body);
      if (g.tokenStatus !== 200) return res(g.tokenStatus, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      return b.get('refresh_token') === ENV.GBP_REFRESH_TOKEN ? res(200, { access_token: 'tok' }) : res(400, { error: 'invalid_grant' });
    }
    if (String(url).startsWith(ACCOUNTS_URL)) return res(200, { accounts: [{ name: 'accounts/999', accountName: 'Personal' }, { name: 'accounts/111', accountName: 'HSF' }] });
    if (String(url).startsWith(LOCATIONS_BASE + '/accounts/999/')) return res(200, { locations: [{ name: 'locations/333', title: 'High School Firewood' }] });
    if (String(url).startsWith(LOCATIONS_BASE + '/accounts/111/')) {
      ok('   locations.list asks only for name,title', /readMask=name%2Ctitle|readMask=name,title/.test(String(url)), url);
      return res(200, { locations: [{ name: 'locations/444', title: 'High School Firewood' }, { name: 'locations/222', title: 'High School Firewood LLC' }] });
    }
    if (String(url).startsWith(API_BASE + '/accounts/111/locations/222/reviews')) {
      if (g.failReviews) return res(403, { error: { message: 'Google My Business API has not been used in project 384652467451 before or it is disabled.' } });
      const u = new URL(url);
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = g.reviews.slice(start, start + 50);
      const more = start + 50 < g.reviews.length;
      if (start > 0 && g.failPage2) return res(500, { error: { message: 'backend error' } });
      return res(200, { reviews: page, totalReviewCount: g.reviews.length, ...(more ? { nextPageToken: String(start + 50) } : {}) });
    }
    return res(404, { error: { message: 'unexpected ' + url } });
  };
  return g;
}

let clock = T0;
const tick = () => (clock += MIN15);
const sync = (db, g, extra = {}) => syncGoogleReviews(db, ENV, { now: tick(), fetchImpl: g.fetchImpl, ...extra });
const one = (raw, sql, ...a) => raw.prepare(sql).get(...a);
const all = (raw, sql, ...a) => raw.prepare(sql).all(...a);
const matchOf = (raw, ext) => one(raw, `SELECT m.* FROM review_matches m JOIN review_events e ON e.id = m.review_event_id WHERE e.source = ? AND e.external_id = ?`, SOURCE, ext);
const eventOf = (raw, ext) => one(raw, `SELECT * FROM review_events WHERE source = ? AND external_id = ?`, SOURCE, ext);
const bonusesFor = (raw, ext) => all(raw, `SELECT b.* FROM driver_bonuses b JOIN review_matches m ON m.id = b.review_match_id JOIN review_events e ON e.id = m.review_event_id
  WHERE e.source = ? AND e.external_id = ?`, SOURCE, ext);
const marks = (raw, orderId) => all(raw, `SELECT * FROM communication_events WHERE order_id = ? AND type = 'REVIEW_ALREADY_REVIEWED'`, orderId);

async function call(method, db, { who = 'OPERATOR', body, qs = '', env = {} } = {}) {
  const res = await feedApi['onRequest' + method]({
    request: new Request('https://x/api/operator/review-feed' + qs, { method: method.toUpperCase(),
      headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret', ...env }, params: {}, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j };
}

const D = addDays(TODAY, -3);          // the delivery day
const R = addDays(TODAY, -1);          // the review day, after it

/* ===================================================================== NOT CONNECTED */
console.log('\n== not connected: one status line, no error, no write, never a crash ==');
{
  const { raw, db } = world();
  const g = google();
  const r = await syncGoogleReviews(db, {}, { now: T0, fetchImpl: g.fetchImpl });
  eq('no secrets: connected false, nothing fetched', [r.ok, r.connected, g.calls.length], [true, false, 0]);
  const r2 = await syncGoogleReviews(db, { GBP_CLIENT_ID: 'x', GBP_CLIENT_SECRET: 'y' }, { now: T0, fetchImpl: g.fetchImpl });
  eq('two of three secrets is still not connected', [r2.connected, feedConfig({ GBP_CLIENT_ID: 'x', GBP_CLIENT_SECRET: 'y' }).missing], [false, ['GBP_REFRESH_TOKEN']]);
  eq('nothing written: no status row, no review', [one(raw, `SELECT COUNT(*) n FROM operator_settings WHERE key = 'google_reviews_feed'`).n, one(raw, 'SELECT COUNT(*) n FROM review_events').n], [0, 0]);
  const st = await feedStatus(db, {});
  eq('the status line', st.words, 'Google reviews: not connected');
  const api = await call('Get', db);
  eq('GET /api/operator/review-feed says the same', [api.status, api.data.status && api.data.status.words], [200, 'Google reviews: not connected']);
  const chk = await call('Post', db, { body: { action: 'check' } });
  eq('CHECK REVIEWS NOW without secrets: 200, not connected', [chk.status, chk.data.result && chk.data.result.connected], [200, false]);
  const n = await notifierRun({ DB: db }, { now: T0 });
  eq('the notifier cron: one line, not connected', n.reviews, { connected: false });
  ok('three secrets are all it needs (account and location are discovered)', feedConfig(ENV).connected === true && feedConfig(ENV).accountId === null);
}

/* ===================================================================== SURE MATCH, BONUS, IDEMPOTENT */
console.log('\n== a sure match: marked like "They left a review", $5 once for five stars, re-fetch writes nothing ==');
{
  const { raw, db } = world();
  const g = google();
  const nancy = delivery(raw, { name: 'Nancy Fields', day: D });
  const dave = delivery(raw, { name: 'Dave Brown', day: D });
  const carol = delivery(raw, { name: 'Carol Smith', day: D });
  const hal = delivery(raw, { name: 'Hal Moore', day: D });
  g.add('g-nancy', 'Nancy Fields', 5, R);
  g.add('g-dave', 'Dave Brown', 2, R);
  g.add('g-carol', 'Carol Smith', 3, R);
  g.add('g-hal', 'H. Moore', 4, R);

  const r = await sync(db, g);
  eq('fetched 4, all new, all sure', [r.ok, r.fetched, r.new, r.sure, r.unsure], [true, 4, 4, 4, 0]);
  ok('it found the verified profile "High School Firewood LLC" and cached it',
    JSON.parse(one(raw, `SELECT value_json v FROM operator_settings WHERE key = 'google_reviews_feed'`).v).discovered.location_id === '222');
  const m = matchOf(raw, 'g-nancy');
  eq('Nancy: MATCHED to her delivery, confident by name and window', [m.status, m.confidence, m.order_id, m.driver_id], ['MATCHED', 'NAME_AND_DELIVERY_WINDOW', nancy.id, nancy.driver]);
  const ev = eventOf(raw, 'g-nancy');
  eq('stored once with Google\'s fields', [ev.reviewer_name, ev.rating, ev.review_text, ev.review_date, ev.review_date_basis], ['Nancy Fields', 5, 'Great wood', R, 'REAL']);
  ok('createTime and updateTime are kept', /createTime|create_time/.test(ev.raw_json) && JSON.parse(ev.raw_json).google.update_time === R + 'T16:00:00.000Z');
  eq('"They left a review" recorded once for her order, by the feed', marks(raw, nancy.id).map((x) => [x.status, x.actor_id]), [['RECORDED', 'GOOGLE_FEED']]);
  eq('$5 EARNED, once, for the driver who delivered it', bonusesFor(raw, 'g-nancy').map((b) => [b.driver_id, b.amount_cents, b.status]), [[nancy.driver, 500, 'EARNED']]);
  eq('2 stars: matched and marked, no bonus', [matchOf(raw, 'g-dave').status, marks(raw, dave.id).length, bonusesFor(raw, 'g-dave').length], ['MATCHED', 1, 0]);
  eq('3 stars: matched, no bonus', [matchOf(raw, 'g-carol').status, bonusesFor(raw, 'g-carol').length], ['MATCHED', 0]);
  eq('"H. Moore" (last name + first initial) is sure; 4 stars pays nothing', [matchOf(raw, 'g-hal').status, bonusesFor(raw, 'g-hal').length], ['MATCHED', 0]);

  const callsBefore = g.calls.length;
  const again = await sync(db, g);
  eq('re-fetch: nothing new, nothing changed', [again.new, again.updated, again.unchanged, again.sure], [0, 0, 4, 0]);
  ok('the cached profile is used: no second accounts.list', !g.calls.slice(callsBefore).some((u) => u.startsWith(ACCOUNTS_URL)));
  eq('still one review row, one match, one mark and one bonus each',
    [one(raw, `SELECT COUNT(*) n FROM review_events WHERE source = ?`, SOURCE).n, one(raw, 'SELECT COUNT(*) n FROM review_matches').n,
      marks(raw, nancy.id).length, bonusesFor(raw, 'g-nancy').length], [4, 4, 1, 1]);
  const soon = await syncGoogleReviews(db, ENV, { now: clock + 60000, fetchImpl: g.fetchImpl });
  eq('the cron never runs inside 15 minutes of the last pass', soon.skipped, 'TOO_SOON');

  /* AN EDIT. Hal's 4 becomes a 5: the bonus is earned now, once. Nancy's comment changes: updated in place, nothing new. */
  const hal4 = g.reviews.find((x) => x.reviewId === 'g-hal');
  hal4.starRating = 'FIVE'; hal4.updateTime = TODAY + 'T12:00:00.000Z';
  const nan = g.reviews.find((x) => x.reviewId === 'g-nancy');
  nan.comment = 'Great wood, stacked perfectly'; nan.updateTime = TODAY + 'T12:05:00.000Z';
  nan.reviewReply = { comment: 'Thank you Nancy!', updateTime: TODAY + 'T13:00:00.000Z' };
  const ed = await sync(db, g);
  eq('edits: 2 updated, 1 bonus from the 4 -> 5 edit', [ed.updated, ed.new, ed.bonuses], [2, 0, 1]);
  eq('Hal now 5 stars and $5 earned once', [eventOf(raw, 'g-hal').rating, bonusesFor(raw, 'g-hal').length], [5, 1]);
  eq('Nancy\'s words and the owner reply updated in place; her date did not move',
    [eventOf(raw, 'g-nancy').review_text, JSON.parse(eventOf(raw, 'g-nancy').raw_json).google.reply.comment, eventOf(raw, 'g-nancy').review_date],
    ['Great wood, stacked perfectly', 'Thank you Nancy!', R]);
  const ed2 = await sync(db, g);
  eq('the same edit seen again changes nothing', [ed2.updated, bonusesFor(raw, 'g-hal').length], [0, 1]);
  /* An edit DOWN after the bonus: the bonus is not taken back by a machine, and the record says so. */
  nan.starRating = 'FOUR'; nan.updateTime = TODAY + 'T14:00:00.000Z';
  await sync(db, g);
  eq('5 -> 4 after the $5: the bonus stays EARNED, noted for a person', [bonusesFor(raw, 'g-nancy').map((b) => b.status), /Not taken back/.test(JSON.parse(eventOf(raw, 'g-nancy').raw_json).feed.note || '')], [['EARNED'], true]);

  /* NOTHING NAME-ONLY UNDOES IT. The old re-evaluation pass (decideMatch, no date rule) skips API reviews. */
  const re = await reevaluateMatches(db, { now: NOW });
  eq('reevaluateMatches looks at no API review', re.looked_at, 0);
}

/* ===================================================================== FOLLOW-UP SKIPS INTO DAY 8 */
console.log('\n== the follow-up: no check-in, no review ask; the next step is the week-later one ==');
{
  const { raw, db } = world();
  const g = google();
  const day = addDays(TODAY, -2);
  const d = delivery(raw, { name: 'Gina Ruiz', day });
  g.add('g-gina', 'Gina Ruiz', 5, addDays(TODAY, -1));
  await sync(db, g);
  const order = one(raw, 'SELECT * FROM orders WHERE id = ?', d.id);
  const day1 = await followUp.followUpFor(db, order, { today: addDays(day, 1) });
  ok('day 1: neither the check-in nor the review ask', day1.step !== 'FOLLOW_UP' && day1.step !== 'REVIEW_REQUEST', { step: day1.step, hold: day1.hold });
  eq('day 1: the review stage is ALREADY_REVIEWED, by the mark', [day1.review_state, day1.review.reviewed_by], ['ALREADY_REVIEWED', 'MARKED']);
  const day8 = await followUp.followUpFor(db, order, { today: addDays(day, 8) });
  ok('day 8: the step is the week-later one, and its words are the share ask',
    (day8.step === 'REFERRAL_ASK' || day8.step === 'THANK_YOU') && day8.referral.ask_in_text === true, { step: day8.step, hold: day8.hold, referral: day8.referral && day8.referral.stage });
  if (followUp.SHARE_AFTER_CHECK_IN_DAYS) {
    /* followup-seq-2 merged: nothing between the review and day 8, then the share ask. */
    const day7 = await followUp.followUpFor(db, order, { today: addDays(day, 7) });
    eq('  (followup-seq-2) day 7 waits, day 8 is REFERRAL_ASK', [day7.step, day7.hold, day8.step], [null, 'SHARE_LATER', 'REFERRAL_ASK']);
  }
  const q = await followUp.followUpQueue(db, { today: addDays(day, 1) });
  ok('the queue holds no check-in or review ask for her', !q.items.some((i) => i.order_id === d.id && (i.step === 'FOLLOW_UP' || i.step === 'REVIEW_REQUEST')));
}

/* ===================================================================== UNSURE: ONE CARD FOR LYLE */
console.log('\n== unsure: a nickname, a spouse, two customers of one name -> one small card each, for Lyle ==');
{
  const { raw, db } = world();
  const g = google();
  const kath = delivery(raw, { name: 'Kathryn Moore', day: D, phone: '404-555-0171' });
  const evan = delivery(raw, { name: 'Evan Park', day: D, address: '12 Fixture Ct' });
  const lee1 = delivery(raw, { name: 'Chris Lee', day: D, phone: '404-555-0172' });
  const lee2 = delivery(raw, { name: 'Chris Lee', day: addDays(D, -1), phone: '404-555-0173', driver: 'Warrick Fixture' });
  g.add('g-kathy', 'Kathy Moore', 5, R);
  g.add('g-jane', 'Jane Park', 5, R);
  g.add('g-lee', 'Chris Lee', 5, R);
  const r = await sync(db, g);
  eq('three unsure, none sure', [r.sure, r.unsure], [0, 3]);
  const mk = matchOf(raw, 'g-kathy');
  eq('Kathy Moore -> NEEDS_REVIEW with Kathryn Moore as the likely one', [mk.status, mk.confidence, mk.order_id], ['NEEDS_REVIEW', 'HOUSEHOLD_AND_NAME', kath.id]);
  eq('Jane Park (spouse of Evan Park) -> NEEDS_REVIEW, Evan\'s delivery', [matchOf(raw, 'g-jane').status, JSON.parse(matchOf(raw, 'g-jane').evidence_json).basis], ['NEEDS_REVIEW', 'HOUSEHOLD']);
  eq('two Chris Lees -> NEEDS_REVIEW, SEVERAL', JSON.parse(matchOf(raw, 'g-lee').evidence_json).basis, 'SEVERAL');
  eq('no mark and no money until Lyle says', [marks(raw, kath.id).length, marks(raw, evan.id).length, one(raw, 'SELECT COUNT(*) n FROM driver_bonuses').n], [0, 0, 0]);

  await deriveObligations(db);
  const cards = (await openObligations(db)).filter((o) => o.type === 'CONFIRM_REVIEWER');
  eq('one CONFIRM_REVIEWER card per unsure review', cards.length, 3);
  const kc = cards.find((c) => c.entity_id === eventOf(raw, 'g-kathy').id);
  eq('the card asks the question', kc && kc.summary, 'Is “Kathy Moore” Kathryn Moore (' + D + ')?');
  eq('no "not matched yet" count from the API feed', (await openObligations(db)).filter((o) => o.type === 'MATCH_REVIEWER').length, 0);
  const { ownerOf, OWNERS } = await import('../../functions/_lib/task-ownership.mjs');
  eq('the card is Lyle\'s', ownerOf({ type: 'OBLIGATION_CONFIRM_REVIEWER' }).owner, OWNERS.LYLE);

  /* YES: Kathy is Kathryn. Marked like the button, matched by a person, $5 for five stars. */
  const yes = await call('Post', db, { body: { action: 'yes', review_event_id: eventOf(raw, 'g-kathy').id } });
  eq('YES: 200, matched, marked, bonus', [yes.status, matchOf(raw, 'g-kathy').status, matchOf(raw, 'g-kathy').confidence, marks(raw, kath.id).length, bonusesFor(raw, 'g-kathy').length],
    [200, 'MATCHED', 'OPERATOR_CONFIRMED', 1, 1]);
  /* NO: Jane is not Evan's household. Nothing marked, nothing paid, the card closes. */
  const no = await call('Post', db, { body: { action: 'no', review_event_id: eventOf(raw, 'g-jane').id } });
  eq('NO: REJECTED, no mark, no bonus', [no.status, matchOf(raw, 'g-jane').status, marks(raw, evan.id).length, bonusesFor(raw, 'g-jane').length], [200, 'REJECTED', 0, 0]);
  /* SOMEONE ELSE: the deliveries before the review, the likeliest first; the pick is the person's decision. */
  const later = delivery(raw, { name: 'Late Customer', day: TODAY });
  const ch = await call('Get', db, { qs: '?review_event_id=' + eventOf(raw, 'g-lee').id });
  const stops = (ch.data.choices || []).map((c) => c.route_stop_id);
  ok('SOMEONE ELSE lists both Chris Lees first', stops.slice(0, 2).sort().join() === [lee1.stop, lee2.stop].sort().join(), stops);
  ok('and never a delivery after the review', !stops.includes(later.stop), stops);
  const bad = await call('Post', db, { body: { action: 'pick', review_event_id: eventOf(raw, 'g-lee').id, route_stop_id: later.stop } });
  eq('a pick of a delivery after the review is refused', [bad.status, bad.data.code || (bad.data.error && bad.data.error.code)], [409, 'REVIEW_BEFORE_DELIVERY']);
  const pick = await call('Post', db, { body: { action: 'pick', review_event_id: eventOf(raw, 'g-lee').id, route_stop_id: lee2.stop } });
  eq('the pick: matched to that delivery, its driver earns the $5', [pick.status, matchOf(raw, 'g-lee').route_stop_id, bonusesFor(raw, 'g-lee').map((b) => b.driver_id)],
    [200, lee2.stop, [lee2.driver]]);
  await deriveObligations(db);
  eq('every card closed by the answers', (await openObligations(db)).filter((o) => o.type === 'CONFIRM_REVIEWER').length, 0);
  const again = await call('Post', db, { body: { action: 'yes', review_event_id: eventOf(raw, 'g-kathy').id } });
  eq('YES twice: still one bonus', [again.status, bonusesFor(raw, 'g-kathy').length], [200, 1]);
}

/* ===================================================================== NEVER BEFORE THE DELIVERY */
console.log('\n== a review dated before the delivery never counts (the 8/29 trap) ==');
{
  const { raw, db } = world();
  const g = google();
  const ord = delivery(raw, { name: 'Oscar Early', day: R });
  g.add('g-oscar', 'Oscar Early', 5, D);            // reviewed two days BEFORE his delivery
  const r = await sync(db, g);
  eq('no match of any kind, no card, no mark, no bonus',
    [r.sure, r.unsure, r.none, matchOf(raw, 'g-oscar') || null, marks(raw, ord.id).length, one(raw, 'SELECT COUNT(*) n FROM driver_bonuses').n], [0, 0, 1, null, 0, 0]);
  const pure = matchFeedReview({ reviewer_name: 'Oscar Early', review_day: D }, [{ route_stop_id: 's', order_id: 'o', route_date: R, customer_name: 'Oscar Early' }]);
  eq('the pure matcher agrees: a later delivery is not a candidate', [pure.kind, pure.considered], ['NONE', 0]);
  const sameDay = matchFeedReview({ reviewer_name: 'Oscar Early', review_day: R }, [{ route_stop_id: 's', order_id: 'o', route_date: R, customer_name: 'Oscar Early', driver_id: 'd' }]);
  eq('the delivery day itself counts', sameDay.kind, 'SURE');
  const far = matchFeedReview({ reviewer_name: 'Oscar Early', review_day: R }, [{ route_stop_id: 's', order_id: 'o', route_date: addDays(R, -31), customer_name: 'Oscar Early', driver_id: 'd' }]);
  eq('31 days before is outside the window', far.kind, 'NONE');
  await deriveObligations(db);
  eq('and no card about it', (await openObligations(db)).filter((o) => /REVIEWER/.test(o.type)).length, 0);
  const re = await reevaluateMatches(db, { now: NOW });
  eq('the name-only re-evaluation cannot attach it either', [re.looked_at, matchOf(raw, 'g-oscar') || null], [0, null]);

  /* History: the first fetch brings old reviews; one more than 30 days old is history only. */
  g.add('g-old', 'Old Timer', 5, addDays(TODAY, -90));
  delivery(raw, { name: 'Old Timer', day: addDays(TODAY, -95) });
  const h = await sync(db, g);
  eq('an old review is stored as history and never matched', [h.history, matchOf(raw, 'g-old') || null, JSON.parse(eventOf(raw, 'g-old').raw_json).feed.decision.kind], [1, null, 'HISTORY']);
}

/* ===================================================================== LATE COMPLETE, SAME REVIEW, DELETIONS */
console.log('\n== a late COMPLETE, a review already pasted, deletions ==');
{
  const { raw, db } = world();
  const g = google();
  g.add('g-late', 'Lana Late', 5, R);
  const r1 = await sync(db, g);
  eq('no delivery yet: NONE, no row', [r1.none, matchOf(raw, 'g-late') || null], [1, null]);
  const lana = delivery(raw, { name: 'Lana Late', day: D });      // the phone synced late
  const r2 = await sync(db, g);
  eq('looked at again within the week: now SURE, marked, paid', [r2.rechecked, r2.sure, marks(raw, lana.id).length, bonusesFor(raw, 'g-late').length], [1, 1, 1, 1]);

  /* Already pasted in the day close-out: the same review is not matched (or paid) twice. */
  const pam = delivery(raw, { name: 'Pam Paste', day: D });
  ins(raw, 'review_events', { id: 'rvw_paste1', source: 'GOOGLE_PASTE', external_id: 'paste:abc', reviewer_name: 'Pam Paste', normalized_name: 'pam paste',
    rating: 5, review_date: R, review_date_basis: 'REAL', imported_at: NOW });
  ins(raw, 'review_matches', { id: 'rvm_paste1', review_event_id: 'rvw_paste1', order_id: pam.id, route_stop_id: pam.stop, driver_id: pam.driver, status: 'MATCHED',
    confidence: 'NAME_AND_DELIVERY_WINDOW', created_at: NOW });
  g.add('g-pam', 'Pam Paste', 5, R);
  const r3 = await sync(db, g);
  eq('linked to the pasted one, no second match or bonus', [r3.same_as, matchOf(raw, 'g-pam') || null, JSON.parse(eventOf(raw, 'g-pam').raw_json).feed.same_as], [1, null, 'rvw_paste1']);

  /* An unsure review that is then deleted on Google: its card closes. A matched one keeps its match and bonus. */
  delivery(raw, { name: 'Kathryn Gone', day: D });
  g.add('g-gone', 'Kathy Gone', 5, R);
  await sync(db, g);
  eq('setup: Kathy Gone is unsure', matchOf(raw, 'g-gone').status, 'NEEDS_REVIEW');
  /* A cut-short listing never sweeps: page 2 fails, the run fails, nothing is called deleted. */
  g.reviews = g.reviews.filter((x) => x.reviewId !== 'g-gone');
  for (let i = 0; i < 60; i++) g.add('g-x' + i, 'Stranger ' + i, 5, addDays(TODAY, -200));
  g.failPage2 = true;
  const cut = await sync(db, g);
  eq('page 2 fails: the run fails and nothing is deleted', [cut.ok, cut.deleted, matchOf(raw, 'g-gone').status], [false, 0, 'NEEDS_REVIEW']);
  const part = await listReviews({ accountId: '111', locationId: '222' }, 'tok', { fetchImpl: (u, o) => { g.failPage2 = false; return g.fetchImpl(u, o); }, maxPages: 1 });
  eq('pages that run out before Google\'s are an incomplete listing', [part.complete, part.reviews.length], [false, 50]);
  g.failPage2 = false;
  const del = await sync(db, g);
  eq('deleted on Google: marked deleted, words erased, the card closed', [del.deleted, JSON.parse(eventOf(raw, 'g-gone').raw_json).feed.deleted_at ? 'yes' : 'no',
    eventOf(raw, 'g-gone').review_text, matchOf(raw, 'g-gone').status], [1, 'yes', null, 'REJECTED']);
  /* Google answers with nothing at all (a wrong location): nothing is "deleted". */
  const keep = g.reviews; g.reviews = [];
  const empty = await sync(db, g);
  eq('an empty answer against stored reviews refuses to sweep', [empty.sweep, empty.deleted, bonusesFor(raw, 'g-late').length, matchOf(raw, 'g-late').status], ['REFUSED_SUSPICIOUS', 0, 1, 'MATCHED']);
  g.reviews = keep;
}

/* ===================================================================== STATUS, FAILURES, CHECK NOW */
console.log('\n== the status line, a failing Google, CHECK REVIEWS NOW ==');
{
  const { raw, db } = world();
  const g = google();
  const okRun = await syncGoogleReviews(db, ENV, { now: Date.now() - 3 * 60000, fetchImpl: g.fetchImpl });
  ok('setup: a good run', okRun.ok);
  const st = await feedStatus(db, ENV);
  eq('"Google reviews: connected, last checked 3 min ago"', st.words, 'Google reviews: connected, last checked 3 min ago');
  const stWorkerOnly = await feedStatus(db, {});
  eq('Pages without the secrets but a recent Worker success still reads connected', stWorkerOnly.connected, true);
  g.tokenStatus = 400;
  const bad = await syncGoogleReviews(db, ENV, { now: Date.now() + MIN15, fetchImpl: g.fetchImpl });
  eq('a refused token: no throw, ok false, the reason kept', [bad.ok, /TOKEN_REFUSED 400: Token has been expired or revoked/.test(bad.error)], [false, true]);
  const st2 = await feedStatus(db, ENV, { now: Date.now() + MIN15 });
  ok('the status says the last check failed and when the last good one was', /^Google reviews: connected, last check failed/.test(st2.words) && /last good check/.test(st2.words), st2.words);
  ok('no secret in what is stored', !/test-refresh|test-client-pw/.test(one(raw, `SELECT value_json v FROM operator_settings WHERE key = 'google_reviews_feed'`).v));
  g.tokenStatus = 200; g.failReviews = true;
  const off = await syncGoogleReviews(db, ENV, { now: Date.now() + 2 * MIN15, fetchImpl: g.fetchImpl });
  ok('the v4 API switched off: GOOGLE_HTTP 403 with Google\'s words', /GOOGLE_HTTP 403: Google My Business API has not been used/.test(off.error), off.error);
  ok('and the cached profile is forgotten so the next run looks again',
    !JSON.parse(one(raw, `SELECT value_json v FROM operator_settings WHERE key = 'google_reviews_feed'`).v).discovered);
  g.failReviews = false;
  /* CHECK REVIEWS NOW through the endpoint, with the secrets on Pages. Google is the mock (no network). */
  const fresh = world();
  const realFetch = globalThis.fetch;
  globalThis.fetch = google().fetchImpl;
  try {
    const now1 = await call('Post', fresh.db, { body: { action: 'check' }, env: ENV });
    eq('CHECK REVIEWS NOW: one fetch, and the status line comes back', [now1.status, now1.data.result.ok, now1.data.result.trigger, /^Google reviews: connected, last checked/.test(now1.data.status.words)],
      [200, true, 'MANUAL', true]);
    const now2 = await call('Post', fresh.db, { body: { action: 'check' }, env: ENV });
    eq('a second tap inside a minute is a skip', now2.data.result.skipped, 'TOO_SOON');
    const nr = await notifierRun({ DB: fresh.db, ...ENV }, { now: Date.now() + MIN15 });
    eq('the notifier cron runs the review pass and logs counts only', [nr.reviews.ok, typeof nr.reviews.fetched], [true, 'number']);
  } finally { globalThis.fetch = realFetch; }
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
if (failures) process.exit(1);
