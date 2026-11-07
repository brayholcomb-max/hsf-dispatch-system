/* THE AUTOMATIC GOOGLE REVIEW FEED (review-feed-1, owner 2026-10-21).
 *
 * "Pull new Google reviews automatically and match them to customers, so nobody has to paste them or tap
 * 'They left a review'." Until now HSF only knew about a review when Bray pasted Google's list into the day
 * close-out (review-paste.mjs) or somebody tapped "They left a review" on the customer card. This reads the
 * HSF Business Profile's own reviews through Google's API, stores each one once, and decides who wrote it.
 *
 * THE SOURCE. Google Business Profile API v4, `accounts/{account}/locations/{location}/reviews`, with an OAuth
 * access token minted from a refresh token (scope business.manage) for the Google account that owns the HSF
 * profile. Config is three secrets: GBP_CLIENT_ID, GBP_CLIENT_SECRET, GBP_REFRESH_TOKEN
 * (docs/ops/GOOGLE_REVIEWS_FEED.md). Any one missing is NOT CONNECTED: one status line, no error, no write, never a
 * crash. The account and location are found with the token (accounts.list, then locations.list, the profile titled
 * "High School Firewood LLC") and cached in the status row; GBP_ACCOUNT_ID / GBP_LOCATION_ID override that if set.
 *
 * STORED ONCE, KEYED BY GOOGLE'S reviewId. review_events (source GOOGLE_API, external_id = reviewId) holds the
 * reviewer's display name, the star rating, the comment, the review's Georgia day (review_date, basis REAL), and
 * in raw_json Google's createTime / updateTime and the owner's reply. A re-fetch of an unchanged review writes
 * nothing (Google's updateTime is the fingerprint), so a fifteen-minute poll costs reads, not writes.
 *   EDITED   (updateTime or reply moved): rating, comment and reply are updated in place. The review's DATE is
 *            its createTime and never moves, so an edit can never make an old review look new. A 5-star edit of a
 *            matched review earns the bonus then (once: UNIQUE driver_bonuses.review_match_id); an edit DOWN after
 *            a bonus was earned leaves the bonus for a person to void (money is not taken back by a machine) and
 *            says so in raw_json.
 *   DELETED  (missing from a COMPLETE listing): marked deleted in raw_json, its words erased, and an open
 *            "Is this them?" card closed (the match is REJECTED, resolved_by GOOGLE_FEED_DELETED). A match and a
 *            bonus already made are kept: the review existed and the driver earned it; a person may void it.
 *            Nothing is swept when the listing was cut short or came back empty against stored reviews (a wrong
 *            location id must not "delete" everything).
 *   OLD      A review already more than MATCH_DAYS old the first time HSF sees it (the first fetch brings the whole
 *            history) is stored as HISTORY and never matched: nobody is asked about it and nobody is paid for it.
 *   SAME     A review HSF already holds from the paste box or the review sheet (same reviewer name, within
 *            SAME_REVIEW_DAYS) is linked to that one (raw_json.feed.same_as) and not matched again, so one review
 *            can never become two matches or two bonuses.
 *
 * WHO WROTE IT (matchFeedReview, pure). Only deliveries ON OR BEFORE the review's day, and no more than
 * MATCH_DAYS before it, are candidates: a review dated before a delivery is never about it (the 8/29 trap: old
 * imported reviews matched by name to later deliveries). Against each candidate the reviewer's name is
 *   FULL       first + last name of the customer (a household "Bob & Jane Smith" is two names), or of the known
 *              identity on the order's phone (customer_identities)
 *   INITIAL    last name plus first initial ("J. Smith" for Lyle Smith, or Lyle Smith for an order under J Smith)
 *   NICKNAME   same last name and a short or common form of the first name (Kathy / Kathryn, Bob / Robert)
 *   HOUSEHOLD  same last name as the household (the order's name, the phone's identity, or another delivery at
 *              the same phone or address), a different first name: a spouse
 *   FIRST_ONLY Google shows one name and it is the customer's first name
 * and the decision is
 *   SURE    FULL or INITIAL hits exactly ONE customer, delivered by ONE driver, in the window. It is marked
 *           exactly as "They left a review" marks it (a REVIEW_ALREADY_REVIEWED row, plus the review MATCHED to the
 *           delivery), so the follow-up skips the review ask, and a 5-star review earns that driver the $5 through
 *           the one bonus rule (review-attribution.createBonus: confirmed-in-app driver, five stars, once).
 *   UNSURE  several customers, or only a NICKNAME / HOUSEHOLD / FIRST_ONLY hit. The match is stored NEEDS_REVIEW
 *           with the likeliest delivery, and one small card goes to Lyle (obligations.mjs CONFIRM_REVIEWER):
 *           "Is '<reviewer>' <customer> (<day>)? YES / NO / SOMEONE ELSE". No mark and no money until he says.
 *   NONE    nothing in the window. No match row and no card; it is looked at again on later runs for a week, in
 *           case the delivery's COMPLETE arrives late from a phone that was offline.
 *
 * WHEN. The notifier Worker's fifteen-minute cron (never more often: MIN_INTERVAL_MINUTES), and "Check reviews now"
 * in the Operator (POST /api/operator/review-feed). The last good fetch is kept in operator_settings
 * (google_reviews_feed) and shown as "Google reviews: connected, last checked 3 min ago" in Help.
 *
 * WHAT IT NEVER DOES: write to Google, text anybody, or decide money on a guess. */
import { newId, audit } from './db.mjs';
import { normalizeName as canonicalName, normalizeAddress } from './canonical.mjs';
import { businessDate, businessDayOf, addDays } from './business-date.mjs';
import { nameKeys, resolveReviewMatch, rejectReviewMatch } from './review-paste.mjs';
import { createBonus } from './review-attribution.mjs';
import { recordCommunication } from './comms.mjs';
import { REVIEW_ALREADY_REVIEWED } from './review-consent.mjs';
import { phoneKey } from './review-lineage.mjs';

export const SOURCE = 'GOOGLE_API';
export const SETTING_KEY = 'google_reviews_feed';
export const ACTOR = 'GOOGLE_FEED';
/* A review is about a delivery made on its day or in the 30 days before it. */
export const MATCH_DAYS = 30;
/* The cron is every 15 minutes; a pass inside 14 minutes of the last one does nothing (a manual /run, a retry). */
export const MIN_INTERVAL_MINUTES = 14;
/* "Check reviews now" may not hammer Google either. */
export const MANUAL_MIN_SECONDS = 60;
/* A review with no match is looked at again for this many days after its date (a late COMPLETE). */
export const RECHECK_DAYS = 7;
/* The same reviewer name already held from the paste box or the sheet within this many days is the same review. */
export const SAME_REVIEW_DAYS = 45;
/* Google's words are kept 30 days, like the pasted ones (review-paste.mjs REVIEW_TEXT_KEEP_DAYS). */
export const TEXT_KEEP_DAYS = 30;
export const PAGE_SIZE = 50;
export const MAX_PAGES = 40;

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const API_BASE = 'https://mybusiness.googleapis.com/v4';
/* The three secrets the feed needs. The account and location ids may also be set (GBP_ACCOUNT_ID, GBP_LOCATION_ID);
   when they are not, they are discovered with the token and cached (discoverLocation). */
export const CONFIG_KEYS = ['GBP_CLIENT_ID', 'GBP_CLIENT_SECRET', 'GBP_REFRESH_TOKEN'];
export const ACCOUNTS_URL = 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts';
export const LOCATIONS_BASE = 'https://mybusinessbusinessinformation.googleapis.com/v1';
/* The verified profile. A second, unverified "High School Firewood" service-area profile exists and is ignored. */
export const LOCATION_TITLE = 'High School Firewood LLC';

const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

/* ------------------------------------------------------------------ CONFIG */

/* The account and location as bare ids, whether the secret was set as "123" or "accounts/123". */
const bareId = (v, prefix) => String(v || '').trim().replace(new RegExp('^.*' + prefix + '/'), '').replace(/\/+$/, '');

export function feedConfig(env) {
  const e = env || {};
  const missing = CONFIG_KEYS.filter((k) => !String(e[k] || '').trim());
  if (missing.length) return { connected: false, missing };
  return {
    connected: true, missing: [],
    clientId: String(e.GBP_CLIENT_ID).trim(), clientSecret: String(e.GBP_CLIENT_SECRET).trim(),
    refreshToken: String(e.GBP_REFRESH_TOKEN).trim(),
    accountId: bareId(e.GBP_ACCOUNT_ID, 'accounts') || null, locationId: bareId(e.GBP_LOCATION_ID, 'locations') || null
  };
}

/* ------------------------------------------------------------------ GOOGLE */

class FeedError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* An error a person can read, with nothing secret in it: Google's own status and message, cut short. */
async function googleError(res, code) {
  let detail = '';
  try {
    const body = await res.json();
    detail = (body && body.error && (body.error_description || body.error.message || body.error.status || body.error)) || '';
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
  } catch { detail = ''; }
  return new FeedError(code, code + ' ' + res.status + (detail ? ': ' + String(detail).slice(0, 160) : ''));
}

export async function accessToken(cfg, { fetchImpl = globalThis.fetch } = {}) {
  const body = new URLSearchParams({
    client_id: cfg.clientId, client_secret: cfg.clientSecret,
    refresh_token: cfg.refreshToken, grant_type: 'refresh_token'
  });
  const res = await fetchImpl(TOKEN_URL, { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  if (!res || res.status !== 200) throw await googleError(res, 'TOKEN_REFUSED');
  const j = await res.json();
  if (!j || !j.access_token) throw new FeedError('TOKEN_REFUSED', 'TOKEN_REFUSED: no access token in the answer');
  return j.access_token;
}

export function reviewsUrl(cfg, pageToken = null) {
  const q = new URLSearchParams({ pageSize: String(PAGE_SIZE), orderBy: 'updateTime desc' });
  if (pageToken) q.set('pageToken', pageToken);
  return API_BASE + '/accounts/' + encodeURIComponent(cfg.accountId) + '/locations/' +
    encodeURIComponent(cfg.locationId) + '/reviews?' + q.toString();
}

/* WHICH PROFILE (coordinator 2026-10-21). With no GBP_ACCOUNT_ID / GBP_LOCATION_ID set, the token finds them: every account
   it can see (Account Management v1 accounts.list), then each account's locations (Business Information v1 locations.list,
   readMask=name,title), and the one titled LOCATION_TITLE. Returns { account_id, location_id, title }, or throws
   LOCATION_NOT_FOUND naming the titles it did see (titles are the business's own public names, never secret). */
async function pagedGet(url, key, token, fetchImpl, code) {
  const out = [];
  let pageToken = null, pages = 0;
  do {
    const u = new URL(url);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const res = await fetchImpl(u.toString(), { headers: { Authorization: 'Bearer ' + token } });
    if (!res || res.status !== 200) throw await googleError(res, code);
    const j = await res.json();
    for (const x of (j && j[key]) || []) out.push(x);
    pageToken = (j && j.nextPageToken) || null;
    pages += 1;
  } while (pageToken && pages < 10);
  return out;
}

export async function discoverLocation(token, { fetchImpl = globalThis.fetch, title = LOCATION_TITLE } = {}) {
  const accounts = await pagedGet(ACCOUNTS_URL + '?pageSize=20', 'accounts', token, fetchImpl, 'ACCOUNTS_HTTP');
  const want = String(title).trim().toLowerCase();
  const seen = [];
  for (const a of accounts) {
    const accountId = bareId(a.name, 'accounts');
    if (!accountId) continue;
    const locs = await pagedGet(LOCATIONS_BASE + '/accounts/' + encodeURIComponent(accountId) + '/locations?readMask=name,title&pageSize=100',
      'locations', token, fetchImpl, 'LOCATIONS_HTTP');
    for (const l of locs) {
      const t = String(l.title || '').trim();
      seen.push(t);
      if (t.toLowerCase() === want) return { account_id: accountId, location_id: bareId(l.name, 'locations'), title: t };
    }
  }
  throw new FeedError('LOCATION_NOT_FOUND', 'LOCATION_NOT_FOUND: no profile titled "' + title + '" (saw: ' +
    (seen.length ? seen.slice(0, 6).join(', ') : 'none') + ')');
}

/* Every review on the profile, page by page. `complete` is false when the pages ran out before Google's did, which
   is what stops a deletion sweep from reading a cut-short list as "everything else was deleted". */
export async function listReviews(cfg, token, { fetchImpl = globalThis.fetch, maxPages = MAX_PAGES } = {}) {
  const reviews = [];
  let pageToken = null, pages = 0, total = null;
  do {
    const res = await fetchImpl(reviewsUrl(cfg, pageToken), { headers: { Authorization: 'Bearer ' + token } });
    if (!res || res.status !== 200) throw await googleError(res, 'GOOGLE_HTTP');
    const j = await res.json();
    pages += 1;
    for (const r of (j && j.reviews) || []) reviews.push(r);
    if (j && j.totalReviewCount !== undefined) total = Number(j.totalReviewCount);
    pageToken = (j && j.nextPageToken) || null;
  } while (pageToken && pages < maxPages);
  return { reviews, pages, total, complete: !pageToken };
}

/* One review in HSF's words. */
export function fromGoogle(g) {
  const reviewer = (g && g.reviewer) || {};
  const name = String(reviewer.displayName || '').trim();
  const reply = g && g.reviewReply ? { comment: g.reviewReply.comment || '', update_time: g.reviewReply.updateTime || null } : null;
  const create = (g && g.createTime) || null;
  return {
    external_id: String((g && (g.reviewId || String(g.name || '').split('/').pop())) || ''),
    reviewer_name: name || 'A Google user',
    anonymous: !!reviewer.isAnonymous || !name,
    rating: STARS[String((g && g.starRating) || '').toUpperCase()] || null,
    comment: (g && typeof g.comment === 'string' && g.comment.trim()) ? g.comment.trim() : null,
    create_time: create,
    update_time: (g && g.updateTime) || create,
    review_day: businessDayOf(create),
    reply
  };
}

/* ------------------------------------------------------------------ NAMES */

const NOT_NAME = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'jr', 'sr', 'ii', 'iii', 'iv']);
export function reviewerParts(name) {
  const w = canonicalName(name).replace(/'/g, '').split(/[\s-]+/).filter((x) => x && !NOT_NAME.has(x));
  if (!w.length) return null;
  return w.length >= 2 ? { first: w[0], last: w[w.length - 1] } : { first: w[0], last: null };
}

/* Common short forms. Only ever an UNSURE hit: it surfaces a candidate for Lyle, it never decides. */
const NICK_GROUPS = [
  ['robert', 'rob', 'bob', 'bobby', 'robbie'], ['william', 'warrick', 'bill', 'billy', 'liam'], ['elizabeth', 'liz', 'beth', 'betsy', 'eliza', 'lizzie'],
  ['katherine', 'kathryn', 'catherine', 'kate', 'katie', 'kathy', 'kat', 'cathy'], ['james', 'jim', 'jimmy', 'jamie'], ['michael', 'mike', 'mikey'],
  ['david', 'dave'], ['daniel', 'dan', 'danny'], ['thomas', 'tom', 'tommy'], ['christopher', 'chris'], ['christine', 'chris', 'christy'],
  ['steven', 'stephen', 'steve'], ['joseph', 'joe', 'joey'], ['anthony', 'tony'], ['susan', 'sue', 'suzy'], ['jennifer', 'jen', 'jenny'],
  ['garrick', 'matt'], ['nicholas', 'nick'], ['benjamin', 'ben'], ['samuel', 'sam'], ['samantha', 'sam'], ['patrick', 'pat'], ['patricia', 'pat', 'patty', 'trish'],
  ['richard', 'rick', 'rich', 'dick'], ['edward', 'ed', 'eddie', 'ted'], ['ansel', 'andy', 'drew'], ['gregory', 'greg'], ['jeffrey', 'jeff'],
  ['kenneth', 'ken', 'kenny'], ['lawrence', 'larry'], ['margaret', 'maggie', 'meg', 'peggy'], ['ronald', 'ron'], ['timothy', 'tim'],
  ['alexander', 'alex'], ['alexandra', 'alex', 'lexi'], ['cynthia', 'cindy'], ['deborah', 'debbie', 'deb'], ['barbara', 'barb'],
  ['teresa', 'terry', 'tess'], ['charles', 'chester', 'chuck'], ['jonathan', 'jon'], ['lyle', 'jack', 'johnny'], ['rebecca', 'becky'],
  ['victoria', 'vicky', 'tori'], ['frederick', 'fred'], ['douglas', 'doug'], ['donald', 'don'], ['gerald', 'jerry'], ['raymond', 'ray']
];
export function nicknameOf(a, b) {
  if (!a || !b || a === b) return false;
  if ((a.length >= 3 && b.startsWith(a)) || (b.length >= 3 && a.startsWith(b))) return true;
  return NICK_GROUPS.some((g) => g.includes(a) && g.includes(b));
}

const KIND_RANK = { FULL: 0, INITIAL: 1, NICKNAME: 2, HOUSEHOLD: 3, FIRST_ONLY: 4 };
const STRONG = new Set(['FULL', 'INITIAL']);

/* How this reviewer's name relates to one delivery, strongest first, or null. */
function relation(rv, d, householdSurnames) {
  const keys = d.keys.concat(d.identity_keys || []).map((k) => k.split('|'));
  if (!rv.last) return keys.some(([f]) => f === rv.first) ? 'FIRST_ONLY' : null;
  if (keys.some(([f, l]) => f === rv.first && l === rv.last)) return 'FULL';
  if (keys.some(([f, l]) => l === rv.last && ((rv.first.length === 1 && f[0] === rv.first) || (f.length === 1 && rv.first[0] === f)))) return 'INITIAL';
  if (keys.some(([f, l]) => l === rv.last && nicknameOf(rv.first, f))) return 'NICKNAME';
  if (householdSurnames.has(rv.last)) return 'HOUSEHOLD';
  return null;
}

/* WHO WROTE IT. `review` is { reviewer_name, review_day }. `deliveries` are completed stops
   { route_stop_id, order_id, route_date, driver_id, customer_name, phone, address, driver_name }; `identities` is a Map of
   phone_key -> { canonical_name, surname }. Pure. Returns { kind: SURE | UNSURE | NONE, basis, pick, candidates, why,
   considered }. A delivery after the review's day is never a candidate. */
export function matchFeedReview(review, deliveries, identities = new Map()) {
  const day = review && review.review_day;
  const out = { kind: 'NONE', basis: null, pick: null, candidates: [], why: '', considered: 0 };
  if (!day) { out.why = 'The review has no date, so it cannot be placed after a delivery.'; return out; }
  const from = addDays(day, -MATCH_DAYS);
  const win = (deliveries || []).filter((d) => d.route_date && d.route_date <= day && d.route_date >= from);
  out.considered = win.length;
  const rv = reviewerParts(review.reviewer_name);
  if (!rv) { out.why = 'Google shows no usable name for this reviewer.'; return out; }

  /* The household: surnames on the order, on the phone's identity, and on any delivery at the same phone or address. */
  const rows = win.map((d) => {
    const pk = phoneKey(d.phone);
    const idn = pk ? identities.get(pk) : null;
    const keys = nameKeys(d.customer_name);
    const identity_keys = idn && idn.canonical_name ? nameKeys(idn.canonical_name) : [];
    const surnames = new Set(keys.concat(identity_keys).map((k) => k.split('|')[1]));
    if (idn && idn.surname) surnames.add(canonicalName(idn.surname).replace(/'/g, '').split(/[\s-]+/).pop());
    return { ...d, keys, identity_keys, pk, addr: normalizeAddress(d.address || ''), surnames };
  });
  const byHouse = new Map();
  for (const r of rows) for (const h of [r.pk && 'p:' + r.pk, r.addr && 'a:' + r.addr].filter(Boolean)) {
    if (!byHouse.has(h)) byHouse.set(h, new Set());
    for (const s of r.surnames) byHouse.get(h).add(s);
  }
  const houseOf = (r) => {
    const s = new Set(r.surnames);
    for (const h of [r.pk && 'p:' + r.pk, r.addr && 'a:' + r.addr].filter(Boolean)) for (const x of byHouse.get(h) || []) s.add(x);
    return s;
  };

  const hits = rows.map((r) => ({ r, kind: relation(rv, r, houseOf(r)) })).filter((h) => h.kind);
  const latest = (a, b) => String(b.r.route_date).localeCompare(String(a.r.route_date));
  const shape = (h) => ({ route_stop_id: h.r.route_stop_id, order_id: h.r.order_id, route_date: h.r.route_date, driver_id: h.r.driver_id || null,
    driver_name: h.r.driver_name || null, customer_name: h.r.customer_name, relation: h.kind });

  const strong = hits.filter((h) => STRONG.has(h.kind)).sort(latest);
  if (strong.length) {
    const customers = new Set(strong.map((h) => h.r.pk || canonicalName(h.r.customer_name)));
    const drivers = new Set(strong.map((h) => h.r.driver_id || ''));
    if (customers.size === 1 && drivers.size === 1) {
      const pick = shape(strong[0]);
      return { ...out, kind: 'SURE', basis: strong[0].kind, pick, candidates: [pick],
        why: strong[0].kind === 'FULL'
          ? 'The reviewer’s name is the name on one delivery in the 30 days before the review.'
          : 'Last name and first initial match one delivery in the 30 days before the review.' };
    }
    const cands = strong.map(shape);
    return { ...out, kind: 'UNSURE', basis: 'SEVERAL', pick: cands[0], candidates: cands.slice(0, 8),
      why: customers.size > 1 ? 'More than one customer in the 30 days before the review has that name.'
        : 'The same customer was delivered by more than one driver in that time.' };
  }
  const weak = hits.sort((a, b) => (KIND_RANK[a.kind] - KIND_RANK[b.kind]) || latest(a, b));
  if (weak.length) {
    const cands = weak.map(shape);
    const k = weak[0].kind;
    return { ...out, kind: 'UNSURE', basis: k, pick: cands[0], candidates: cands.slice(0, 8),
      why: k === 'NICKNAME' ? 'Same last name, and the first name could be a short form of the customer’s.'
        : k === 'HOUSEHOLD' ? 'Same last name as the household, a different first name: maybe a spouse.'
          : 'Google shows only a first name, and it is this customer’s.' };
  }
  out.why = 'Nobody delivered to in the 30 days before the review has that name.';
  return out;
}

/* ------------------------------------------------------------------ DATABASE */

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/* Completed real deliveries between two days (inclusive). */
export async function feedDeliveries(db, { from, to }) {
  const { results = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, r.driver_id, r.route_date, o.customer_name, o.phone, o.address,
            d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.status = 'COMPLETE' AND r.route_date >= ? AND r.route_date <= ?
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.status <> 'CANCELED'
        AND r.practice_session_id IS NULL
        /* A part of an Operator split that collected nothing is not where the review is credited (split-order-1). */
        /* COALESCE, or an ordinary stop (no snapshot, or no visit.split) makes this NULL and NOT NULL drops it: every
           normal delivery vanished from review matching (maps-cost-1 gate on the combined head, 11/7). */
        AND NOT COALESCE(json_valid(s.operational_snapshot_json)
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.split'), 0) IN (1, 'true')
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.final'), 0) IN (0, 'false'), 0)
      ORDER BY r.route_date DESC`
  ).bind(from, to).all().catch(() => ({ results: [] }));
  return results;
}

async function identitiesFor(db, deliveries) {
  const keys = [...new Set(deliveries.map((d) => phoneKey(d.phone)).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT phone_key, canonical_name, surname FROM customer_identities WHERE phone_key IN (${part.map(() => '?').join(',')})`
    ).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results) out.set(r.phone_key, r);
  }
  return out;
}

/* "THEY LEFT A REVIEW", exactly as the customer card's button records it (comms.js): one REVIEW_ALREADY_REVIEWED row per
   order, ever. */
export async function markReviewed(db, orderId, { by = ACTOR, note = null, actorType = 'SYSTEM' } = {}) {
  if (!orderId) return { recorded: false };
  const had = await db.prepare(`SELECT id FROM communication_events WHERE order_id = ? AND type = ? LIMIT 1`)
    .bind(orderId, REVIEW_ALREADY_REVIEWED).first().catch(() => null);
  if (had) return { recorded: false, already: true, id: had.id };
  const rec = await recordCommunication(db, { orderId, type: REVIEW_ALREADY_REVIEWED, channel: 'NONE', bodyText: note,
    status: 'RECORDED', actorType, actorId: by });
  return { recorded: true, id: rec.id };
}

async function bonusFor(db, matchId, { now, by = ACTOR, person = false }) {
  const full = await db.prepare(
    `SELECT m.*, e.rating, e.review_date, e.confirmed_date, e.review_date_basis
       FROM review_matches m JOIN review_events e ON e.id = m.review_event_id WHERE m.id = ?`).bind(matchId).first();
  if (!full || Number(full.rating) !== 5) return null;
  return createBonus(db, full, { newId, now, actor: by, confirmedByPerson: person });
}

/* Is this review one HSF already holds from the paste box or the sheet? */
async function sameReviewElsewhere(db, ev) {
  const { results = [] } = await db.prepare(
    `SELECT id, review_date, confirmed_date, imported_at FROM review_events
      WHERE normalized_name = ? AND COALESCE(source, '') <> ? AND id <> ?`
  ).bind(ev.normalized_name, SOURCE, ev.id).all().catch(() => ({ results: [] }));
  const day = ev.review_date;
  return results.find((r) => {
    const other = businessDayOf(r.review_date) || businessDayOf(r.confirmed_date) || businessDayOf(r.imported_at);
    if (!other || !day) return true;
    const ms = Math.abs(Date.parse(other + 'T12:00:00Z') - Date.parse(day + 'T12:00:00Z'));
    return ms <= SAME_REVIEW_DAYS * 86400000;
  }) || null;
}

/* Decide one stored review and write what the decision says. Returns the decision with what was written. */
async function decideAndApply(db, ev, deliveries, identities, { now }) {
  const feed = parse(ev.raw_json).feed || {};
  const decision = matchFeedReview({ reviewer_name: ev.reviewer_name, review_day: ev.review_date }, deliveries, identities);
  const evidence = { source: SOURCE, reviewer_name: ev.reviewer_name, review_day: ev.review_date, tier: decision.kind, basis: decision.basis,
    why: decision.why, considered: decision.considered, candidates: decision.candidates };
  const out = { kind: decision.kind, match_id: null, bonus: null, marked: false };
  if (decision.kind === 'NONE') {
    await saveFeed(db, ev, { ...feed, decision: { kind: 'NONE', at: now, considered: decision.considered } });
    return out;
  }
  const c = decision.pick;
  const matchId = newId('rvm');
  const sure = decision.kind === 'SURE';
  const res = await db.prepare(
    `INSERT OR IGNORE INTO review_matches (id, review_event_id, order_id, route_stop_id, driver_id, status, confidence, evidence_json,
                                           created_at, resolved_at, decided_at, decided_candidates)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(matchId, ev.id, c.order_id, c.route_stop_id, c.driver_id, sure ? 'MATCHED' : 'NEEDS_REVIEW',
    sure ? 'NAME_AND_DELIVERY_WINDOW' : 'HOUSEHOLD_AND_NAME', JSON.stringify(evidence), now, sure ? now : null, now,
    decision.considered).run();
  if (!Number((res.meta && res.meta.changes) || 0)) return { ...out, kind: 'ALREADY_DECIDED' };
  out.match_id = matchId;
  await saveFeed(db, ev, { ...feed, decision: { kind: decision.kind, at: now, considered: decision.considered } });
  if (sure) {
    const m = await markReviewed(db, c.order_id, { note: 'Google review by ' + ev.reviewer_name + (ev.rating ? ', ' + ev.rating + ' stars' : '') });
    out.marked = m.recorded;
    out.bonus = await bonusFor(db, matchId, { now });
  }
  await audit(db, { actorType: 'SYSTEM', actorId: ACTOR, action: sure ? 'REVIEW_FEED_MATCHED' : 'REVIEW_FEED_UNSURE',
    entityType: 'review_match', entityId: matchId,
    after: { order_id: c.order_id, basis: decision.basis, bonus: out.bonus ? !!out.bonus.created : null } }).catch(() => null);
  return out;
}

async function saveFeed(db, ev, feed) {
  const raw = parse(ev.raw_json);
  raw.feed = feed;
  ev.raw_json = JSON.stringify(raw);
  await db.prepare(`UPDATE review_events SET raw_json = ? WHERE id = ?`).bind(ev.raw_json, ev.id).run();
}

/* Erase Google's words older than TEXT_KEEP_DAYS. The rating, the name and the match stay. */
export async function purgeFeedText(db, { now = Date.now() } = {}) {
  const cutoff = new Date(now - TEXT_KEEP_DAYS * 86400000).toISOString();
  const res = await db.prepare(`UPDATE review_events SET review_text = NULL WHERE source = ? AND review_text IS NOT NULL AND imported_at < ?`)
    .bind(SOURCE, cutoff).run().catch(() => null);
  return Number((res && res.meta && res.meta.changes) || 0);
}

/* ------------------------------------------------------------------ STATUS */

export async function readStatus(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(SETTING_KEY).first().catch(() => null);
  return row ? parse(row.value_json) : {};
}

async function writeStatus(db, value, now) {
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(SETTING_KEY, JSON.stringify(value), now, ACTOR).run();
}

const agoWords = (iso, nowMs) => {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const min = Math.max(0, Math.round((nowMs - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return min + ' min ago';
  const h = Math.round(min / 60);
  if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago');
  return Math.round(h / 24) + ' days ago';
};

/* THE ONE STATUS LINE. Connected when this side has the three secrets, or when the Worker (which may hold them alone)
   fetched successfully in the last two hours. */
export async function feedStatus(db, env, { now = Date.now() } = {}) {
  const cfg = feedConfig(env);
  const st = await readStatus(db);
  const recent = st.last_success_at && (now - Date.parse(st.last_success_at)) < 2 * 3600e3;
  const connected = cfg.connected || !!recent;
  const lastOk = agoWords(st.last_success_at, now);
  const failing = !!(st.last_error_at && (!st.last_success_at || st.last_error_at > st.last_success_at));
  let words;
  if (!connected) words = 'Google reviews: not connected';
  else if (failing) words = 'Google reviews: connected, last check failed ' + (agoWords(st.last_error_at, now) || '') +
    (lastOk ? ' (last good check ' + lastOk + ')' : '');
  else words = 'Google reviews: connected, ' + (lastOk ? 'last checked ' + lastOk : 'not checked yet');
  return {
    connected, configured_here: cfg.connected, missing: cfg.connected ? [] : cfg.missing,
    last_success_at: st.last_success_at || null, last_attempt_at: st.last_attempt_at || null,
    last_error: failing ? (st.last_error || null) : null, last_error_at: failing ? st.last_error_at : null,
    last_result: st.last_result || null, review_count: st.review_count === undefined ? null : st.review_count,
    profile: st.discovered ? { title: st.discovered.title || null, discovered_at: st.discovered.at || null } : null,
    words
  };
}

/* ------------------------------------------------------------------ THE SYNC */

/* Fetch, store, decide. `trigger` CRON | MANUAL. Never throws: a failure is a status line and a result. */
export async function syncGoogleReviews(db, env, { now = Date.now(), fetchImpl = globalThis.fetch, trigger = 'CRON', force = false } = {}) {
  const cfg = feedConfig(env);
  if (!cfg.connected) return { ok: true, connected: false, line: 'Google reviews: not connected' };
  const nowIsoStr = new Date(now).toISOString();
  const st = await readStatus(db);
  const sinceLast = st.last_attempt_at ? (now - Date.parse(st.last_attempt_at)) : Infinity;
  const floor = trigger === 'MANUAL' || force ? MANUAL_MIN_SECONDS * 1000 : MIN_INTERVAL_MINUTES * 60000;
  if (sinceLast < floor) return { ok: true, connected: true, skipped: 'TOO_SOON', next_in_seconds: Math.ceil((floor - sinceLast) / 1000) };
  await writeStatus(db, { ...st, last_attempt_at: nowIsoStr, trigger }, nowIsoStr);

  const result = { fetched: 0, new: 0, updated: 0, unchanged: 0, deleted: 0, history: 0, same_as: 0,
    sure: 0, unsure: 0, none: 0, rechecked: 0, bonuses: 0, marked: 0, sweep: null };
  try {
    const token = await accessToken(cfg, { fetchImpl });
    /* The profile: set by secret, else the one discovered last time, else discovered now (and cached). */
    let where = null;
    if (!cfg.accountId || !cfg.locationId) {
      const cached = st.discovered && st.discovered.account_id && st.discovered.location_id ? st.discovered : null;
      where = cached || await discoverLocation(token, { fetchImpl });
      if (!cached) {
        where = { ...where, at: nowIsoStr };
        await writeStatus(db, { ...(await readStatus(db)), discovered: where }, nowIsoStr);
        result.discovered = true;
      }
      cfg.accountId = cfg.accountId || where.account_id;
      cfg.locationId = cfg.locationId || where.location_id;
    }
    let listing;
    try { listing = await listReviews(cfg, token, { fetchImpl }); }
    catch (e) {
      /* A cached profile that no longer answers is forgotten, so the next run looks again. */
      if (where && /GOOGLE_HTTP (403|404)/.test(String(e && e.message))) {
        const keep = await readStatus(db);
        delete keep.discovered;
        await writeStatus(db, keep, nowIsoStr);
      }
      throw e;
    }
    result.fetched = listing.reviews.length;

    /* What HSF already holds from this source, in one read. */
    const { results: held = [] } = await db.prepare(
      `SELECT e.id, e.external_id, e.reviewer_name, e.normalized_name, e.rating, e.review_text, e.review_date, e.raw_json, e.imported_at,
              m.id AS match_id, m.status AS match_status
         FROM review_events e LEFT JOIN review_matches m ON m.review_event_id = e.id
        WHERE e.source = ?`).bind(SOURCE).all();
    const byExt = new Map(held.map((h) => [h.external_id, h]));
    const seen = new Set();
    const toDecide = [];

    for (const g of listing.reviews) {
      const r = fromGoogle(g);
      if (!r.external_id || seen.has(r.external_id)) continue;
      seen.add(r.external_id);
      const google = { create_time: r.create_time, update_time: r.update_time, reply: r.reply, anonymous: r.anonymous };
      const have = byExt.get(r.external_id);
      if (!have) {
        const id = newId('rvw');
        const old = r.review_day && r.review_day < addDays(businessDate(now), -MATCH_DAYS);
        const feed = { first_seen_at: nowIsoStr, ...(old ? { decision: { kind: 'HISTORY', at: nowIsoStr } } : {}) };
        const ev = { id, reviewer_name: r.reviewer_name, normalized_name: canonicalName(r.reviewer_name), rating: r.rating,
          review_text: r.comment, review_date: r.review_day, raw_json: JSON.stringify({ google, feed }) };
        const ins = await db.prepare(
          `INSERT OR IGNORE INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating, review_text, review_date,
                                                review_date_basis, raw_json, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, SOURCE, r.external_id, ev.reviewer_name, ev.normalized_name, r.rating, r.comment, r.review_day,
          r.review_day ? 'REAL' : 'NONE', ev.raw_json, nowIsoStr).run();
        if (!Number((ins.meta && ins.meta.changes) || 0)) { result.unchanged += 1; continue; }   // a parallel run stored it
        result.new += 1;
        if (old) { result.history += 1; continue; }
        toDecide.push(ev);
        continue;
      }
      const raw = parse(have.raw_json);
      const was = raw.google || {};
      const feed = raw.feed || {};
      const back = !!feed.deleted_at;
      const changed = back || was.update_time !== google.update_time || JSON.stringify(was.reply || null) !== JSON.stringify(google.reply || null) ||
        Number(have.rating || 0) !== Number(r.rating || 0);
      if (!changed) { result.unchanged += 1; continue; }
      result.updated += 1;
      const nextFeed = { ...feed, last_edit_seen_at: nowIsoStr };
      if (back) { delete nextFeed.deleted_at; nextFeed.restored_at = nowIsoStr; }
      const prevRating = have.rating === null || have.rating === undefined ? null : Number(have.rating);
      if (have.match_status === 'MATCHED' && prevRating === 5 && r.rating !== 5) {
        const bon = await db.prepare(`SELECT id, status FROM driver_bonuses WHERE review_match_id = ?`).bind(have.match_id).first().catch(() => null);
        if (bon) nextFeed.note = 'Rating changed from 5 to ' + (r.rating || '?') + ' after the $5 was earned (' + bon.status + '). Not taken back automatically.';
      }
      await db.prepare(
        `UPDATE review_events SET rating = ?, review_text = ?, reviewer_name = ?, raw_json = ? WHERE id = ?`
      ).bind(r.rating, r.comment, r.reviewer_name, JSON.stringify({ ...raw, google, feed: nextFeed }), have.id).run();
      /* An edit up to five stars on a review already matched to a delivery earns the bonus now (once). */
      if (have.match_status === 'MATCHED' && r.rating === 5 && prevRating !== 5) {
        const b = await bonusFor(db, have.match_id, { now: nowIsoStr });
        if (b && b.created) result.bonuses += 1;
      }
    }

    /* DELETED: only from a complete listing, and never "everything" (a wrong location answers with nothing). */
    const gone = held.filter((h) => !seen.has(h.external_id) && !parse(h.raw_json).feed?.deleted_at);
    const trusted = listing.complete && !(listing.reviews.length === 0 && held.length > 0) &&
      !(held.length >= 10 && gone.length > held.length / 2);
    result.sweep = trusted ? 'DONE' : (listing.complete ? 'REFUSED_SUSPICIOUS' : 'SKIPPED_INCOMPLETE');
    if (trusted) {
      for (const h of gone) {
        const raw = parse(h.raw_json);
        raw.feed = { ...(raw.feed || {}), deleted_at: nowIsoStr };
        await db.prepare(`UPDATE review_events SET review_text = NULL, raw_json = ? WHERE id = ?`).bind(JSON.stringify(raw), h.id).run();
        if (h.match_id && h.match_status === 'NEEDS_REVIEW') {
          await db.prepare(`UPDATE review_matches SET status = 'REJECTED', resolved_at = ?, resolved_by = 'GOOGLE_FEED_DELETED' WHERE id = ? AND status = 'NEEDS_REVIEW'`)
            .bind(nowIsoStr, h.match_id).run();
        }
        result.deleted += 1;
      }
    }

    /* A WEEK OF SECOND LOOKS: a review that matched nobody is decided again while a late COMPLETE could still arrive. */
    const recheckFrom = addDays(businessDate(now), -RECHECK_DAYS);
    for (const h of held) {
      if (h.match_id || !seen.has(h.external_id) || !h.review_date || h.review_date < recheckFrom) continue;
      const f = parse(h.raw_json).feed || {};
      if (f.same_as || f.deleted_at || (f.decision && f.decision.kind === 'HISTORY')) continue;
      if (toDecide.some((x) => x.id === h.id)) continue;
      toDecide.push({ ...h });
      result.rechecked += 1;
    }

    if (toDecide.length) {
      const days = toDecide.map((e) => e.review_date).filter(Boolean).sort();
      const deliveries = days.length ? await feedDeliveries(db, { from: addDays(days[0], -MATCH_DAYS), to: days[days.length - 1] }) : [];
      const identities = await identitiesFor(db, deliveries);
      for (const ev of toDecide) {
        const twin = await sameReviewElsewhere(db, ev);
        if (twin) {
          const feed = parse(ev.raw_json).feed || {};
          if (!feed.same_as) { await saveFeed(db, ev, { ...feed, same_as: twin.id }); result.same_as += 1; }
          continue;
        }
        const d = await decideAndApply(db, ev, deliveries, identities, { now: nowIsoStr });
        if (d.kind === 'SURE') result.sure += 1;
        else if (d.kind === 'UNSURE') result.unsure += 1;
        else if (d.kind === 'NONE') result.none += 1;
        if (d.marked) result.marked += 1;
        if (d.bonus && d.bonus.created) result.bonuses += 1;
      }
    }

    await purgeFeedText(db, { now });
    const done = nowIsoStr;   // the moment this pass looked at Google
    const keep = await readStatus(db);
    await writeStatus(db, { ...keep, last_success_at: done, last_attempt_at: nowIsoStr, trigger,
      first_success_at: keep.first_success_at || done, last_result: result,
      review_count: listing.total !== null ? listing.total : listing.reviews.length }, done);
    return { ok: true, connected: true, trigger, ...result };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 220);
    const keep = await readStatus(db).catch(() => ({}));
    await writeStatus(db, { ...keep, last_attempt_at: nowIsoStr, last_error: msg, last_error_at: nowIsoStr, trigger }, nowIsoStr).catch(() => null);
    return { ok: false, connected: true, trigger, error: msg, ...result };
  }
}

/* ------------------------------------------------------------------ LYLE'S ANSWERS */

async function openFeedMatch(db, reviewEventId) {
  return db.prepare(
    `SELECT m.*, e.reviewer_name, e.review_date, e.rating FROM review_matches m JOIN review_events e ON e.id = m.review_event_id
      WHERE e.id = ? AND e.source = ?`).bind(reviewEventId, SOURCE).first().catch(() => null);
}

/* The deliveries Lyle can pick from for "Someone else": every delivery in the 30 days up to the review's day, the
   likeliest first. Never one after the review. */
export async function choicesFor(db, reviewEventId) {
  const m = await openFeedMatch(db, reviewEventId);
  if (!m || !m.review_date) return { ok: false, code: 'NO_SUCH_REVIEW', message: 'No such review.' };
  const deliveries = await feedDeliveries(db, { from: addDays(m.review_date, -MATCH_DAYS), to: m.review_date });
  const identities = await identitiesFor(db, deliveries);
  const dec = matchFeedReview({ reviewer_name: m.reviewer_name, review_day: m.review_date }, deliveries, identities);
  const first = new Set(dec.candidates.map((c) => c.route_stop_id));
  const ordered = dec.candidates.concat(deliveries.filter((d) => !first.has(d.route_stop_id)).map((d) => ({
    route_stop_id: d.route_stop_id, order_id: d.order_id, route_date: d.route_date, driver_id: d.driver_id || null,
    driver_name: d.driver_name || null, customer_name: d.customer_name, relation: null })));
  return { ok: true, review_event_id: reviewEventId, reviewer_name: m.reviewer_name, review_date: m.review_date,
    match_id: m.id, status: m.status, choices: ordered.slice(0, 40) };
}

/* YES (the card's delivery) or a pick from "Someone else": the person's decision, the mark, and the bonus. */
export async function confirmFeedMatch(db, reviewEventId, { routeStopId = null, by = 'operator', now = new Date().toISOString() } = {}) {
  const m = await openFeedMatch(db, reviewEventId);
  if (!m) return { ok: false, code: 'NO_SUCH_REVIEW', message: 'No such review.' };
  const stopId = routeStopId || m.route_stop_id;
  if (!stopId) return { ok: false, code: 'NO_SUCH_DELIVERY', message: 'Pick the delivery this review is for.' };
  const stop = await db.prepare(`SELECT s.id, s.order_id, r.route_date FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`)
    .bind(stopId).first().catch(() => null);
  if (!stop) return { ok: false, code: 'NO_SUCH_DELIVERY', message: 'Pick the delivery this review is for.' };
  if (m.review_date && stop.route_date && stop.route_date > m.review_date) {
    return { ok: false, code: 'REVIEW_BEFORE_DELIVERY', message: 'That delivery was after the review, so the review is not about it.' };
  }
  const r = await resolveReviewMatch(db, m.id, { routeStopId: stop.id, by, now });
  if (!r.ok) return r;
  const mark = await markReviewed(db, stop.order_id, { by, actorType: 'OPERATOR', note: 'Google review by ' + m.reviewer_name });
  return { ...r, marked: mark.recorded, order_id: stop.order_id };
}

/* NO: not that customer, and not one to chase. The card closes; nothing is marked or paid. */
export async function rejectFeedMatch(db, reviewEventId, { by = 'operator', now = new Date().toISOString() } = {}) {
  const m = await openFeedMatch(db, reviewEventId);
  if (!m) return { ok: false, code: 'NO_SUCH_REVIEW', message: 'No such review.' };
  return rejectReviewMatch(db, m.id, { by, now });
}
