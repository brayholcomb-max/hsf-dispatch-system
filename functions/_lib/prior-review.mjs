/* HAS THIS CUSTOMER ALREADY LEFT HSF A GOOGLE REVIEW? (review-ref-1, owner 2026-11-13)
 *
 * Bray: "Since we have the connection to the Google reviews, tell the guys 'just ask for a referral instead of a
 * review'. We could be asking so many people to leave a review, they say yes, but don't realize they already left one."
 *
 * Google allows one review per account per business, so a returning customer who reviewed last month (or last season)
 * cannot review again. At the door the driver should thank them for it and ask for a referral. This module answers the
 * question BEFORE the delivery, for a customer, from everything HSF already holds. It never asks Google anything: the
 * review feed (google-reviews-feed.mjs, every 15 minutes) already stores every review on the profile in review_events.
 *
 * TWO KINDS OF EVIDENCE, and only HIGH ever changes what the driver says.
 *
 *   A RECORD (HIGH). Somebody or something already decided this household reviewed:
 *     ORDER    an order at this phone (or this order) has review_status ALREADY (the order sheet's "Review context")
 *     MARKED   a REVIEW_ALREADY_REVIEWED row on an order at this phone ("They left a review", or a SURE feed match)
 *     MATCHED  a review MATCHED to an order at this phone (feed SURE, Lyle's YES, the paste box, the sheet)
 *     DOOR     a driver recorded "already reviewed" at the door on an earlier delivery at this phone
 *     SHEET    a review row that carries this phone (the "Reviewed Customers" sheet)
 *   A GOOGLE NAME (HIGH only when it is safe). The reviewer's display name is the customer's FIRST AND LAST name (a
 *   household "Bob & Jane Smith" is two names; the phone's known identity counts too), the review is dated on or before
 *   the day asked about, it is not anonymous or deleted, it is not already matched to a DIFFERENT household, and no
 *   other HSF customer (another phone) has that same full name. Any of those failing is LOW.
 *   LOW also covers the weak shapes: first initial + last name ("J. Smith"), first name + last initial ("Lyle S."), or a
 *   short form of the first name with the same last name ("Kathy" for Kathryn). LOW is reported, never acted on.
 *
 * What a wrong HIGH costs: the driver asks a customer who never reviewed for a referral instead of a review. The driver
 * page has a way out ("They say they never left a review"), which puts the ordinary review ask back and tells HSF.
 * What a miss costs: today's behaviour (the ordinary ask, and "They said they already left a review").
 *
 * Reads only. Pure decision (decidePriorReview) + one loader (priorReviewsFor) that reads a bounded set of rows: the
 * reviews HSF holds (a few hundred) and the review records (fewer), never the whole order table. */
import { normalizeName as canonicalName } from './canonical.mjs';
import { nameKeys } from './review-paste.mjs';
import { phoneKey } from './review-lineage.mjs';
import { reviewerParts, nicknameOf, readStatus as readFeedStatus } from './google-reviews-feed.mjs';
import { businessDate, businessDayOf } from './business-date.mjs';

export const HIGH = 'HIGH';
export const LOW = 'LOW';
export const BASIS = {
  ORDER: 'ORDER', MARKED: 'MARKED', MATCHED: 'MATCHED', DOOR: 'DOOR', SHEET: 'SHEET',
  GOOGLE_NAME: 'GOOGLE_NAME', GOOGLE_NAME_SHARED: 'GOOGLE_NAME_SHARED', GOOGLE_NAME_PARTIAL: 'GOOGLE_NAME_PARTIAL'
};
const RECORD_RANK = { MATCHED: 0, SHEET: 1, MARKED: 2, DOOR: 3, ORDER: 4 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
/* "Oct 12", or "Oct 12, 2025" when it is not the year of `asOf`. */
export function shortDay(day, asOf = null) {
  if (!isDay(day)) return '';
  const [y, m, d] = day.split('-').map(Number);
  return MONTHS[m - 1] + ' ' + d + (isDay(asOf) && Number(asOf.slice(0, 4)) !== y ? ', ' + y : '');
}

/* What the Operator's order card says. Only a HIGH answer is ever shown as "Already reviewed". */
export function priorReviewWords(p, asOf = null) {
  if (!p || p.confidence !== HIGH) return null;
  const when = shortDay(p.review_date, asOf);
  if (p.source === 'GOOGLE') return 'Already reviewed (Google' + (when ? ', ' + when : '') + ')';
  if (p.basis === BASIS.DOOR) return 'Already reviewed (told the driver' + (when ? ', ' + when : '') + ')';
  if (p.basis === BASIS.ORDER) return 'Already reviewed (marked on the order)';
  return 'Already reviewed (marked' + (when ? ', ' + when : '') + ')';
}

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const fullKey = (p) => (p && p.first && p.last ? p.first + '|' + p.last : null);

/* The names a customer stands for, as first|last keys: the order's name and the phone's known identity. */
export function customerNameKeys(customerName, identityName = null) {
  return [...new Set(nameKeys(customerName).concat(identityName ? nameKeys(identityName) : []))];
}

/* How a reviewer's name relates to a customer's keys: FULL, PARTIAL, or null. Pure. */
export function nameRelation(reviewerName, keys, parsed = undefined) {
  const rv = parsed === undefined ? reviewerParts(reviewerName) : parsed;
  if (!rv || !rv.last || !Array.isArray(keys) || !keys.length) return null;
  const pairs = keys.map((k) => k.split('|'));
  if (pairs.some(([f, l]) => f === rv.first && l === rv.last)) return 'FULL';
  const partial = pairs.some(([f, l]) =>
    /* "J. Smith" for Lyle Smith */
    (l === rv.last && rv.first.length === 1 && f[0] === rv.first) ||
    /* "Lyle S." for Lyle Smith */
    (f === rv.first && rv.last.length === 1 && l[0] === rv.last) ||
    /* "Kathy Smith" for Kathryn Smith */
    (l === rv.last && rv.first.length > 1 && nicknameOf(rv.first, f)));
  return partial ? 'PARTIAL' : null;
}

/* THE DECISION, pure.
   customer: { order_id, customer_name, phone, identity_name }
   facts:    { records: [{ basis, day, review_date, order_id }], reviews: [{ id, reviewer_name, review_date, anonymous,
               deleted, matched_phone_keys: [] }], owners: Map(fullKey -> Set(phone_key)) for the hit names, asOf }
   Returns { reviewed, confidence, basis, source, review_date, reviewer_name, review_event_id } or a NONE shape. */
export function decidePriorReview(customer, facts = {}) {
  const none = { reviewed: false, confidence: null, basis: null, source: null, review_date: null, reviewer_name: null,
    review_event_id: null };
  const asOf = facts.asOf || null;
  const records = (facts.records || []).slice().sort((a, b) =>
    (RECORD_RANK[a.basis] - RECORD_RANK[b.basis]) || String(b.review_date || b.day || '').localeCompare(String(a.review_date || a.day || '')));
  if (records.length) {
    const r = records[0];
    const dated = records.find((x) => isDay(x.review_date));
    return { ...none, reviewed: true, confidence: HIGH, basis: r.basis,
      source: dated ? 'GOOGLE' : (r.basis === BASIS.DOOR ? 'DRIVER' : 'HSF'),
      review_date: dated ? dated.review_date : (isDay(r.day) ? r.day : null),
      reviewer_name: dated && dated.reviewer_name ? dated.reviewer_name : null,
      review_event_id: dated && dated.review_event_id ? dated.review_event_id : null };
  }

  const keys = customerNameKeys(customer && customer.customer_name, customer && customer.identity_name);
  if (!keys.length) return none;
  const myPhone = phoneKey(customer && customer.phone);
  const hits = [];
  for (const rv of facts.reviews || []) {
    if (!rv || rv.anonymous || rv.deleted) continue;
    if (asOf && isDay(rv.review_date) && rv.review_date > asOf) continue;
    /* Already matched to another household's order: that review is somebody else's. */
    const others = (rv.matched_phone_keys || []).filter((k) => k && k !== myPhone);
    if (others.length && !(rv.matched_phone_keys || []).includes(myPhone)) continue;
    const rel = nameRelation(rv.reviewer_name, keys, rv.parts);
    if (rel) hits.push({ rv, rel });
  }
  if (!hits.length) return none;
  const latest = (a, b) => String(b.rv.review_date || '').localeCompare(String(a.rv.review_date || ''));
  const shape = (h, confidence, basis) => ({ ...none, reviewed: confidence === HIGH, confidence, basis, source: 'GOOGLE',
    review_date: isDay(h.rv.review_date) ? h.rv.review_date : null, reviewer_name: h.rv.reviewer_name || null,
    review_event_id: h.rv.id || null });
  const full = hits.filter((h) => h.rel === 'FULL').sort(latest);
  if (full.length) {
    const owners = facts.owners instanceof Map ? facts.owners : new Map();
    const clean = full.find((h) => {
      const k = fullKey(h.rv.parts === undefined ? reviewerParts(h.rv.reviewer_name) : h.rv.parts);
      const holders = [...(owners.get(k) || [])].filter((p) => p !== myPhone);
      /* Another HSF customer (another phone, or one with no phone when this one has none) has this exact name. */
      return holders.length === 0;
    });
    if (clean && myPhone) return shape(clean, HIGH, BASIS.GOOGLE_NAME);
    if (clean && !myPhone) return shape(clean, LOW, BASIS.GOOGLE_NAME_SHARED);
    return shape(full[0], LOW, BASIS.GOOGLE_NAME_SHARED);
  }
  return shape(hits.sort(latest)[0], LOW, BASIS.GOOGLE_NAME_PARTIAL);
}

/* ------------------------------------------------------------------ THE LOADER */

const all = async (db, sql, binds = []) => {
  try { const { results = [] } = await db.prepare(sql).bind(...binds).all(); return results; } catch { return []; }
};

/* THE READS, ASKED TOGETHER (TODAY's budget, today-round-trips): the records (bounded by how many reviews and marks
   exist), every stored review with the households it is matched to, and the phones' known identities. They are all
   started before anything is awaited, so on TODAY's coalescing binding (d1-coalesce.mjs) they ride the same round trip as
   the reads issued beside them; elsewhere they run in parallel. */
const RECORD_SQL = [
  `SELECT 'ORDER' AS kind, id AS order_id, phone, updated_at AS at, NULL AS review_date, NULL AS reviewer_name, NULL AS review_event_id, NULL AS payload
     FROM orders WHERE UPPER(TRIM(COALESCE(review_status, ''))) = 'ALREADY'`,
  `SELECT 'MARKED' AS kind, c.order_id, o.phone, c.occurred_at AS at, NULL AS review_date, NULL AS reviewer_name, NULL AS review_event_id, NULL AS payload
     FROM communication_events c JOIN orders o ON o.id = c.order_id WHERE c.type = 'REVIEW_ALREADY_REVIEWED'`,
  `SELECT 'MATCHED' AS kind, m.order_id, o.phone, NULL AS at, e.review_date, e.reviewer_name, m.review_event_id, NULL AS payload
     FROM review_matches m JOIN orders o ON o.id = m.order_id JOIN review_events e ON e.id = m.review_event_id WHERE m.status = 'MATCHED'`,
  `SELECT 'DOOR' AS kind, s.order_id, o.phone, COALESCE(ce.client_created_at, ce.server_received_at) AS at, NULL AS review_date,
          NULL AS reviewer_name, NULL AS review_event_id, ce.event_payload_json AS payload
     FROM completion_events ce JOIN route_stops s ON s.id = ce.route_stop_id JOIN orders o ON o.id = s.order_id
    WHERE ce.event_type = 'REVIEW_STATUS' AND ce.event_payload_json LIKE '%ALREADY REVIEWED%'`,
  `SELECT 'SHEET' AS kind, NULL AS order_id, phone, NULL AS at, review_date, reviewer_name, id AS review_event_id, NULL AS payload
     FROM review_events WHERE phone IS NOT NULL AND TRIM(phone) <> ''`
];
const REVIEWS_SQL = `SELECT id, source, reviewer_name, review_date, confirmed_date, imported_at, raw_json FROM review_events`;
const MATCHED_SQL = `SELECT m.review_event_id, o.phone FROM review_matches m JOIN orders o ON o.id = m.order_id WHERE m.status = 'MATCHED'`;

/* Every statement is issued synchronously here (all() calls prepare/all before its first await). */
const readMany = (db, list) => Promise.all(list.map(([sql, binds]) => all(db, sql, binds || [])));

function recordsOf(rows) {
  const out = [];
  for (const r of rows) {
    if (r.kind === 'DOOR') {
      const p = parse(r.payload);
      if (String(p.outcome || '').toUpperCase().trim() !== 'ALREADY REVIEWED') continue;
      /* ON_FILE is the phone repeating THIS module's answer back (the driver page knew); it is not new evidence, and
         counting it would turn a name match into a record forever. */
      if (String(p.detail || '').toUpperCase().trim() === 'ON_FILE') continue;
    }
    const pk = phoneKey(r.phone);
    if (r.kind === 'SHEET' && !pk) continue;
    out.push({ basis: BASIS[r.kind], order_id: r.order_id || null, pk, day: businessDayOf(r.at),
      review_date: isDay(r.review_date) ? r.review_date : null, reviewer_name: r.reviewer_name || null,
      review_event_id: r.review_event_id || null });
  }
  return out;
}

function reviewsOf(rows, matchedRows) {
  const matched = new Map();
  for (const r of matchedRows) {
    if (!matched.has(r.review_event_id)) matched.set(r.review_event_id, []);
    matched.get(r.review_event_id).push(phoneKey(r.phone));
  }
  return rows.map((r) => {
    const raw = parse(r.raw_json);
    const name = String(r.reviewer_name || '').trim();
    const day = isDay(r.review_date) ? r.review_date : (businessDayOf(r.confirmed_date) || null);
    return { id: r.id, source: r.source, reviewer_name: name, review_date: day, parts: reviewerParts(name),
      anonymous: !name || /^a google user$/i.test(name) || !!(raw.google && raw.google.anonymous),
      deleted: !!(raw.feed && raw.feed.deleted_at), matched_phone_keys: matched.get(r.id) || [] };
  });
}

/* Who else holds a full name: every HSF customer (by phone key) whose order or known identity is that first+last. Read
   by last name only, so it stays small; all names asked together. */
async function ownersOf(db, fullKeys) {
  const out = new Map();
  const keys = fullKeys.filter((k) => { const last = k.split('|')[1]; return last && last.length >= 2; });
  if (!keys.length) return out;
  const list = [];
  for (const k of keys) {
    const like = '%' + k.split('|')[1] + '%';
    list.push([`SELECT customer_name AS name, phone FROM orders WHERE LOWER(customer_name) LIKE ?
                 AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL`, [like]]);
    list.push([`SELECT canonical_name AS name, phone_key AS phone FROM customer_identities WHERE LOWER(canonical_name) LIKE ?`, [like]]);
  }
  const res = await readMany(db, list);
  keys.forEach((k, i) => {
    const set = new Set();
    for (const r of res[2 * i].concat(res[2 * i + 1])) if (nameKeys(r.name).includes(k)) set.add(phoneKey(r.phone) || '(no phone)');
    out.set(k, set);
  });
  return out;
}

/* THE ANSWER FOR SEVERAL CUSTOMERS AT ONCE. `customers` are orders: { id, customer_name, phone }. `asOf` is the day the
   question is asked for (a route's day; default today). Returns Map(order_id -> decision). Never throws: a failed read is
   "nothing known", which is today's behaviour. One round of reads, two when a full name needs its owners checked. */
export async function priorReviewsFor(db, customers, { asOf = businessDate(Date.now()) } = {}) {
  const out = new Map();
  const list = (customers || []).filter((c) => c && c.id);
  if (!list.length) return out;
  try {
    const pks = [...new Set(list.map((c) => phoneKey(c.phone)).filter(Boolean))];
    const idReads = [];
    for (let i = 0; i < pks.length; i += 80) {
      const part = pks.slice(i, i + 80);
      idReads.push([`SELECT phone_key, canonical_name FROM customer_identities WHERE phone_key IN (${part.map(() => '?').join(',')})`, part]);
    }
    const res = await readMany(db, RECORD_SQL.map((q) => [q]).concat([[REVIEWS_SQL], [MATCHED_SQL]], idReads));
    const records = recordsOf([].concat(...res.slice(0, RECORD_SQL.length)));
    const reviews = reviewsOf(res[RECORD_SQL.length], res[RECORD_SQL.length + 1]);
    const identities = new Map();
    for (const r of [].concat(...res.slice(RECORD_SQL.length + 2))) identities.set(r.phone_key, r.canonical_name);

    const pending = [];
    for (const c of list) {
      const pk = phoneKey(c.phone);
      /* A Google review dated after the day asked about is not "already". */
      const mine = records.filter((r) => r.order_id === c.id || (pk && r.pk === pk))
        .filter((r) => !asOf || !(isDay(r.review_date) && r.review_date > asOf));
      const customer = { order_id: c.id, customer_name: c.customer_name, phone: c.phone, identity_name: pk ? identities.get(pk) || null : null };
      pending.push({ c, customer, records: mine });
    }
    /* Which full names need an owner check: only those on a review that could make a HIGH answer. */
    const wanted = new Set();
    for (const p of pending) {
      if (p.records.length || !phoneKey(p.c.phone)) continue;
      const keys = customerNameKeys(p.customer.customer_name, p.customer.identity_name);
      for (const rv of reviews) {
        if (!rv.anonymous && !rv.deleted && nameRelation(rv.reviewer_name, keys, rv.parts) === 'FULL') wanted.add(fullKey(rv.parts));
      }
    }
    const owners = wanted.size ? await ownersOf(db, [...wanted].filter(Boolean)) : new Map();
    for (const p of pending) {
      /* `searched` (review-status-1): the review list was read and this customer has a first + last name to look for.
         Without both, "nothing found" means nothing (a failed read returns no rows), so it can never become "No review yet". */
      const keys = customerNameKeys(p.customer.customer_name, p.customer.identity_name);
      const searched = reviews.length > 0 && keys.length > 0;
      out.set(p.c.id, { ...decidePriorReview(p.customer, { records: p.records, reviews, owners, asOf }), searched,
        near_name: searched ? nearNameReview(reviews, keys, { asOf, phone: p.c.phone }) : false });
    }
  } catch { /* nothing known */ }
  return out;
}

/* WHAT THE DRIVER'S PHONE IS SENT: only a HIGH answer, and only what the page needs. Never the reviewer's words. */
export function priorReviewForDriver(p) {
  if (!p || p.confidence !== HIGH) return null;
  return { reviewed: true, source: p.source, basis: p.basis, review_date: p.review_date || null };
}

/* ------------------------------------------------------------------ THE LINE ON THE DRIVER'S STOP (review-status-1)
 *
 * Owner (Bray) 2026-11-23: "Design the app so drivers know in the app if people have left a review." Each stop shows one
 * short line by the customer's name: "Already left us a Google review" (with its date when known), "No review yet", or
 * nothing at all when HSF cannot say.
 *
 *   REVIEWED  a HIGH answer (above). The review step already asks for a referral instead (review-ref-1).
 *   NOT_YET   ALL of: no record and no Google name match of any strength (not even LOW), no review even close to the
 *             name (`near_name`: the same last name, a spouse included), the review list was actually read and the
 *             customer has a first + last name to look for (`searched`), AND the Google review feed fetched
 *             the whole profile successfully in the last FEED_FRESH_HOURS. A stale or unconnected feed means HSF does not
 *             know, so nothing is shown.
 *   null      everything else: a LOW match, a failed read, no name, a quiet feed. The phone shows nothing.
 *
 * NOT_YET is information, not a different ask: everybody who has not reviewed is asked the same neutral way (Google's
 * policy forbids review gating). Its only cost when wrong: the customer reviewed under a name HSF cannot tie to them,
 * and the driver asks as he would have anyway ("They said they already left a review" is still on the page). */
export const FEED_FRESH_HOURS = 48;

/* IS ANY REVIEW EVEN CLOSE TO THIS NAME? (review-status-1) Wider than nameRelation on purpose, because it only ever
   withholds "No review yet": the same last name with any first name (a spouse, "Bob" for Robert, "J." for Lyle), or a
   Google name that is one word and is the customer's first name. A review already matched to another household only is
   somebody else's and is skipped, as are anonymous, deleted and later-dated ones. Pure. */
export function nearNameReview(reviews, keys, { asOf = null, phone = null } = {}) {
  const pairs = (keys || []).map((k) => k.split('|'));
  if (!pairs.length) return false;
  const myPhone = phoneKey(phone);
  return (reviews || []).some((rv) => {
    if (!rv || rv.anonymous || rv.deleted) return false;
    if (asOf && isDay(rv.review_date) && rv.review_date > asOf) return false;
    const m = rv.matched_phone_keys || [];
    if (m.length && !m.includes(myPhone)) return false;
    const parts = rv.parts === undefined ? reviewerParts(rv.reviewer_name) : rv.parts;
    if (!parts) return false;
    return pairs.some(([f, l]) => (parts.last ? parts.last === l : parts.first === f || parts.first === l));
  });
}

/* Is the review feed's last good fetch recent enough for "nothing found" to mean "no review yet"? Pure. */
export function feedIsFresh(status, now = Date.now()) {
  const t = Date.parse((status && status.last_success_at) || '');
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  /* A last check stamped in the future is a clock problem, not freshness. */
  if (age < -5 * 60e3 || age >= FEED_FRESH_HOURS * 3600e3) return false;
  /* A profile that answered with no reviews at all is not a listing to trust "not yet" against. */
  const n = status.review_count;
  return n === undefined || n === null || Number(n) > 0;
}

export async function reviewFeedFresh(db, now = Date.now()) {
  try { return feedIsFresh(await readFeedStatus(db), now); } catch { return false; }
}

/* WHAT THE DRIVER'S PHONE IS SENT for the line: 'REVIEWED', 'NOT_YET' or null. Pure. The date of a REVIEWED answer
   travels in prior_review (priorReviewForDriver), never twice. */
export function reviewKnownForDriver(p, { feedFresh = false } = {}) {
  if (p && p.confidence === HIGH) return 'REVIEWED';
  if (p && !p.confidence && p.reviewed === false && p.searched === true && p.near_name === false && feedFresh === true) return 'NOT_YET';
  return null;
}
