/* GOOGLE'S REVIEW LIST, PASTED (day close-out, owner 2026-10-12).
 *
 * "Reviews: a paste box. Bray pastes Google's review list text: reviewer name, stars, 'Yesterday' / '21 hours ago' /
 * '1 week ago', text, owner replies." HSF cannot read Google's reviews on its own, so the owner copies the list off Google
 * and pastes it here; this file turns that wall of text into reviews, matches each to a delivered customer, and keeps the
 * ones it could not match open until a person resolves them.
 *
 * THE PARSER is deliberately forgiving, because Google's page copies differently from one screen to the next:
 *   stars   "5 stars" · "Rated 5.0 out of 5" · "5/5" · "★★★★★" · five separate lines that each say "star" (an accessibility
 *           copy). Empty stars ("star_border", "☆") are not counted. No star marker at all is an UNKNOWN rating, never a 5.
 *   dates   "Yesterday" · "21 hours ago" · "a week ago" · "3 weeks ago" · "Edited 2 days ago" · "Oct 10, 2026" · "10/10/2026",
 *           turned into a calendar date against the moment of the paste (relative words are only as exact as Google makes them,
 *           and the precision is kept: "a week ago" is a week give or take).
 *   owner replies  "Response from the owner ..." and everything under it until the next reviewer is IGNORED: they are not
 *           reviews, their date is not a review date, and their text is never stored.
 *   noise   "Local Guide", "3 reviews", "2 photos", "Like", "Share", "Report review" and the like are skipped.
 *
 * THE MATCH is by name against the customers HSF delivered to in the weeks before the review:
 *   CONFIDENT  the reviewer's first and last name are those of exactly one delivered customer (a household "Bob & Jane Smith"
 *              is two names) in the window, delivered by one driver. Applied automatically; the $5 follows (review-attribution).
 *   POSSIBLE   the same last name with a different or short first name, or a full-name match that is ambiguous or outside the
 *              window. One tap to confirm, or pick another customer.
 *   UNMATCHED  anything else, including a shared first name only ("Kathryn Morland" is not "Kathryn Hillingham" on its face;
 *              she may be, and Bray says so). It goes to "Couldn't match, review later" and stays open until resolved.
 * A person's pick is never overridden, a review is stored once however many times the list is pasted (its key ignores the
 * date, which moves every day), and one review earns one bonus (UNIQUE on driver_bonuses.review_match_id).
 *
 * WHAT IS KEPT. The match and the rating are kept for good. The review's words are kept for 30 days and then erased (Google's
 * terms), by purgeReviewText(); the reviewer's name stays, because the match needs it.
 */
import { fnv1aHex, normalizeName as canonicalName } from './canonical.mjs';
import { newId, nowIso, audit } from './db.mjs';
import { addDays, businessDate } from './business-date.mjs';
import { createBonus } from './review-attribution.mjs';

export const REVIEW_TEXT_KEEP_DAYS = 30;
export const SOURCE = 'GOOGLE_PASTE';
/* How far before a review a delivery can be and still count as "the" delivery: the weeks a customer takes to write one. */
export const MATCH_WINDOW_DAYS = 45;
/* A full-name match this much older is only POSSIBLE. */
export const FAR_WINDOW_DAYS = 180;

/* ------------------------------------------------------------------ PARSING */

const NOISE = [
  /^local guide\b/i, /^\d+\s+(reviews?|photos?|videos?)\b/i, /^\d+\s*(reviews?|photos?)\s*·/i, /^like$/i, /^share$/i, /^report( review)?$/i,
  /^helpful$/i, /^reply$/i, /^more$/i, /^translate/i, /^see original/i, /^flag/i, /^thumb_up/i, /^thumb_down/i, /^…$/, /^\.\.\.$/,
  /^photo of /i, /^original$/i, /^new$/i, /^·$/, /^verified/i, /^\d+\s*·\s*\d+/, /^google$/i, /^more_vert$/i, /^share review/i
];
const isNoise = (l) => NOISE.some((re) => re.test(l));
const REPLY = /^(response|reply|replies)\s+from\s+(the\s+)?(owner|business|high school firewood)|^\(?owner\)?\s*(response|reply)|^owner response|^response from (the )?owner/i;
const STAR_GLYPHS = /[★⭐]/g;
const EMPTY_STAR = /(star_border|star_outline|☆|star_half)/i;

const WORD_NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function numOf(s) {
  const t = String(s || '').toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  return WORD_NUM[t] || null;
}

/* The date a line says, or null when the line is not a date. `nowMs` is the moment of the paste. Returns
   { date, precision_days, words } with the calendar date in Georgia. */
export function parseReviewDate(line, nowMs) {
  const raw = String(line || '').trim().replace(/^(edited|posted|updated)\s+/i, '').replace(/\s+on google$/i, '').trim();
  if (!raw) return null;
  const t = raw.toLowerCase();
  const day = (offsetDays, precision) => ({ date: addDays(businessDate(nowMs), -offsetDays), precision_days: precision, words: raw });
  if (/^(today|just now|now)$/.test(t)) return day(0, 0);
  if (t === 'yesterday') return day(1, 0);
  let m = /^(a|an|\d+|[a-z]+)\s+(second|minute|min|hour|hr)s?\s+ago$/.exec(t);
  if (m && numOf(m[1]) !== null) {
    const n = numOf(m[1]);
    const unit = m[2].startsWith('h') ? 3600e3 : (m[2].startsWith('m') ? 60e3 : 1e3);
    return { date: businessDate(nowMs - n * unit), precision_days: 0, words: raw };
  }
  m = /^(a|an|\d+|[a-z]+)\s+(day|week|month|year)s?\s+ago$/.exec(t);
  if (m && numOf(m[1]) !== null) {
    const n = numOf(m[1]);
    const per = { day: [1, 0], week: [7, 3], month: [30, 15], year: [365, 90] }[m[2]];
    return day(n * per[0], per[1]);
  }
  /* "Oct 10, 2026" / "October 10" / "10/10/2026" / "10/10" */
  m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(t);
  if (m && MONTHS[m[1].slice(0, 4) === 'sept' ? 'sept' : m[1].slice(0, 3)]) {
    const mon = MONTHS[m[1].slice(0, 4) === 'sept' ? 'sept' : m[1].slice(0, 3)];
    const nowY = Number(businessDate(nowMs).slice(0, 4));
    let year = m[3] ? Number(m[3]) : nowY;
    let d = year + '-' + String(mon).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
    if (!m[3] && d > businessDate(nowMs)) d = (year - 1) + d.slice(4);
    return { date: d, precision_days: 0, words: raw };
  }
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(t);
  if (m) {
    const nowY = Number(businessDate(nowMs).slice(0, 4));
    let year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : nowY;
    let d = year + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
    if (!m[3] && d > businessDate(nowMs)) d = (year - 1) + d.slice(4);
    return { date: d, precision_days: 0, words: raw };
  }
  return null;
}

/* The rating a line carries, or null. A line made only of star words counts them (five lines of "star" = 5). */
function ratingOfLine(line) {
  const l = String(line || '').trim();
  if (!l) return null;
  let m = /(?:rated\s+)?(\d(?:\.\d)?)\s*(?:\/|out of)\s*5/i.exec(l);
  if (m) return Math.max(0, Math.min(5, Math.round(Number(m[1]))));
  m = /^(?:rated\s+)?(\d(?:\.\d)?)[\s-]*stars?\b/i.exec(l) || /\b(\d(?:\.\d)?)[\s-]?stars?\b/i.exec(l);
  if (m && /^[\s\d.\-a-z★☆·|,]*$/i.test(l) && l.length < 40) return Math.max(0, Math.min(5, Math.round(Number(m[1]))));
  const glyphs = (l.match(STAR_GLYPHS) || []).length;
  if (glyphs && /^[★⭐☆\s]+/.test(l)) return Math.min(5, glyphs);
  return null;
}

/* A line that is only star words ("star", "star star star", "★"): its count of FULL stars, else null. */
function starTokenCount(line) {
  const l = String(line || '').trim();
  if (!l) return null;
  if (EMPTY_STAR.test(l) && !/^(?:\s*(?:star|stars|★|⭐|star_border|star_outline|star_half|☆)\s*)+$/i.test(l)) return null;
  if (!/^(?:\s*(?:star|stars|★|⭐|star_border|star_outline|star_half|☆)\s*)+$/i.test(l)) return null;
  const toks = l.split(/\s+|(?=[★☆⭐])/).filter(Boolean);
  return toks.filter((t) => /^(star|★|⭐)$/i.test(t)).length;
}

/* "Kathryn Morland" looks like a person's name: a few short words, no sentence punctuation. */
function looksLikeName(l) {
  const s = String(l || '').trim();
  if (!s || s.length > 60) return false;
  if (/[.!?:;@]$/.test(s) && !/\b(jr|sr|mr|mrs|ms|dr)\.$/i.test(s)) return false;
  const words = s.split(/\s+/);
  if (words.length > 5) return false;
  if (/\d/.test(s)) return false;
  return /^[\p{L}][\p{L}'’.\-&\s]*$/u.test(s);
}

/* What one header line says: a rating, a date, or both ("★★★★★ 1 week ago", "5 stars · Yesterday"). Null for any other line. */
const DATE_TAIL = /^(.*?)(?:\s*[·|•,]\s*|\s+-\s+|\s{2,}|\s+)((?:edited\s+|posted\s+)?(?:yesterday|today|just now|(?:an?|\d+|[a-z]+)\s+(?:second|minute|min|hour|hr|day|week|month|year)s?\s+ago|[a-z]{3,9}\.?\s+\d{1,2}(?:,\s*\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?))\s*$/i;
function headerFacts(line, now) {
  const l = String(line || '').trim();
  if (!l) return null;
  const tokens = starTokenCount(l);
  if (tokens !== null) return { stars: tokens };
  const d0 = parseReviewDate(l, now);
  if (d0 && ratingOfLine(l) === null) return { date: d0 };
  const m = DATE_TAIL.exec(l);
  if (m) {
    const date = parseReviewDate(m[2], now);
    const head = m[1].trim();
    const tk = starTokenCount(head), ex = ratingOfLine(head);
    if (date && (tk !== null || ex !== null)) return { date, ...(tk !== null && ex === null ? { stars: tk } : { explicit: ex }) };
  }
  const ex = ratingOfLine(l);
  if (ex !== null) return { explicit: ex };
  return null;
}

/* The reviews in a pasted block of Google text. Returns { reviews, skipped } where each review is
   { reviewer_name, rating, rating_known, date, date_precision_days, date_words, text }. Never throws. */
export function parseGoogleReviews(input, { now = Date.now() } = {}) {
  const lines = String(input || '').replace(/\r/g, '').split('\n')
    .map((l) => l.replace(/[​ ]/g, ' ').trim()).filter((l) => l && !isNoise(l));
  const facts = lines.map((l) => (REPLY.test(l) ? null : headerFacts(l, now)));
  const isReply = lines.map((l) => REPLY.test(l));

  /* A reviewer's name is an ordinary short line followed straight away by a rating or a date. */
  const headerLines = (i) => {
    let n = 0;
    for (let k = i + 1; k < lines.length && k <= i + 6; k++) { if (facts[k]) n += 1; else break; }
    return n;
  };

  const reviews = [], skipped = [];
  let cur = null, inReply = false;
  const finish = () => {
    if (cur) { cur.text = cur.textLines.join(' ').replace(/\s+/g, ' ').trim(); delete cur.textLines; reviews.push(cur); }
    cur = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (isReply[i]) { inReply = true; continue; }
    if (!facts[i] && looksLikeName(l) && headerLines(i) > 0) {
      finish(); inReply = false;
      cur = { reviewer_name: l, stars: 0, star_line_seen: false, explicit: null, date: null, date_precision_days: 0, date_words: null, textLines: [] };
      let k = i + 1;
      for (; k < lines.length && facts[k]; k++) {
        const f = facts[k];
        if (f.date && !cur.date) { cur.date = f.date.date; cur.date_precision_days = f.date.precision_days; cur.date_words = f.date.words; }
        if (f.stars !== undefined) { cur.stars += f.stars; cur.star_line_seen = true; }
        if (f.explicit !== undefined && cur.explicit === null) cur.explicit = f.explicit;
      }
      i = k - 1;
      continue;
    }
    if (inReply) continue;                          // the owner's words are not a review
    if (!cur) { skipped.push(l); continue; }
    if (facts[i]) continue;                         // a stray header line inside a review is not its text
    cur.textLines.push(l);
  }
  finish();

  return {
    reviews: reviews.map((r) => {
      const rating = r.explicit !== null ? r.explicit : (r.star_line_seen ? Math.min(5, r.stars) : null);
      return { reviewer_name: r.reviewer_name, rating, rating_known: rating !== null, date: r.date,
        date_precision_days: r.date_precision_days, date_words: r.date_words, text: r.text };
    }),
    skipped
  };
}

/* ------------------------------------------------------------------ NAMES */

const NOT_NAME_WORDS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'jr', 'sr', 'ii', 'iii', 'iv']);
function words(name) {
  return canonicalName(name).replace(/'/g, '').split(/[\s-]+/).filter((w) => w && !NOT_NAME_WORDS.has(w));
}
/* The first+last pairs a customer's name stands for: "Bob & Jane Smith" is bob|smith and jane|smith. */
export function nameKeys(customerName) {
  const raw = String(customerName || '');
  const parts = raw.split(/\s*(?:&|\band\b|\+)\s*/i).map((p) => words(p)).filter((w) => w.length);
  if (!parts.length) return [];
  const last = parts[parts.length - 1];
  const sharedLast = last.length > 1 ? last[last.length - 1] : null;
  const keys = new Set();
  for (const w of parts) {
    if (w.length >= 2) keys.add(w[0] + '|' + w[w.length - 1]);
    else if (w.length === 1 && sharedLast && parts.length > 1) keys.add(w[0] + '|' + sharedLast);
  }
  return [...keys];
}
const keyOfReviewer = (name) => { const w = words(name); return w.length >= 2 ? { first: w[0], last: w[w.length - 1] } : null; };

/* Does `first` plausibly name the same first name as `other`? ("Kath" / "Kathryn", "K" / "Kathryn") */
const sameFirstish = (a, b) => a === b || (a.length >= 3 && b.startsWith(a)) || (b.length >= 3 && a.startsWith(b)) || (a.length === 1 && b[0] === a);

/* Rank the delivered customers for one review. `deliveries` are
   { route_stop_id, order_id, route_date, driver_id, customer_name, ... }. Returns { tier, candidates, why } where tier is
   CONFIDENT | POSSIBLE | UNMATCHED and candidates are the deliveries in the order Bray should see them. */
export function matchReview(review, deliveries) {
  const rk = keyOfReviewer(review.reviewer_name);
  const rdate = review.date || null;
  const slack = Number(review.date_precision_days || 0) + 1;
  const inWindow = (d) => !rdate || (d.route_date <= addDays(rdate, slack) && d.route_date >= addDays(rdate, -(MATCH_WINDOW_DAYS + slack)));
  const inFar = (d) => !rdate || (d.route_date <= addDays(rdate, slack) && d.route_date >= addDays(rdate, -(FAR_WINDOW_DAYS + slack)));
  const rows = deliveries.map((d) => ({ d, keys: nameKeys(d.customer_name) }));
  const out = { tier: 'UNMATCHED', candidates: [], why: 'No delivered customer has that name.' };
  if (!rk) { out.why = 'Google shows only one name for this reviewer, so nothing links it to a customer.'; return rank(out, rows, review, rdate); }
  const full = rows.filter((r) => r.keys.includes(rk.first + '|' + rk.last));
  const fullWin = full.filter((r) => inWindow(r.d));
  const orders = (list) => [...new Set(list.map((r) => r.d.order_id))];
  const customersOf = (list) => [...new Set(list.map((r) => r.keys.slice().sort().join('+')))];
  if (fullWin.length) {
    const drivers = [...new Set(fullWin.map((r) => r.d.driver_id))];
    if (customersOf(fullWin).length === 1 && drivers.length === 1) {
      /* One customer, one driver: the most recent delivery before the review is the one. */
      const best = fullWin.slice().sort((a, b) => b.d.route_date.localeCompare(a.d.route_date))[0].d;
      return { tier: 'CONFIDENT', candidates: [best], why: 'The reviewer’s name is the name on one delivery in the weeks before the review.',
        confidence: 'NAME_AND_DELIVERY_WINDOW', pick: best };
    }
    const cands = fullWin.map((r) => r.d);
    return { tier: 'POSSIBLE', candidates: cands, why: customersOf(fullWin).length > 1
      ? 'More than one customer has that name.' : 'The same customer was delivered by more than one driver in that time.',
      confidence: 'HOUSEHOLD_AND_NAME', pick: cands[0] };
  }
  const farOnly = full.filter((r) => inFar(r.d));
  if (farOnly.length) {
    const cands = farOnly.map((r) => r.d).sort((a, b) => b.route_date.localeCompare(a.route_date));
    return { tier: 'POSSIBLE', candidates: cands, why: 'The name matches, but the delivery was a long time before the review.',
      confidence: 'HOUSEHOLD_AND_NAME', pick: cands[0] };
  }
  /* Same last name, a different or short first name: a household member, or a nickname. */
  const lastOnly = rows.filter((r) => r.keys.some((k) => { const [f, l] = k.split('|'); return l === rk.last && sameFirstish(rk.first, f) || l === rk.last; }) && inFar(r.d));
  if (lastOnly.length) {
    const cands = lastOnly.map((r) => r.d).sort((a, b) => b.route_date.localeCompare(a.route_date));
    return { tier: 'POSSIBLE', candidates: cands, why: 'Same last name as a customer. Confirm it is the same household.',
      confidence: 'HOUSEHOLD_AND_NAME', pick: cands[0] };
  }
  return rank(out, rows, review, rdate);
}

/* UNMATCHED still shows the deliveries a person would pick from: same first name first, then the nearest in time. */
function rank(out, rows, review, rdate) {
  const rk = keyOfReviewer(review.reviewer_name);
  const first = words(review.reviewer_name)[0] || '';
  const near = rows.filter((r) => !rdate || (r.d.route_date <= addDays(rdate, 2) && r.d.route_date >= addDays(rdate, -(FAR_WINDOW_DAYS))));
  const score = (r) => (first && r.keys.some((k) => sameFirstish(first, k.split('|')[0])) ? 0 : 1);
  const list = near.slice().sort((a, b) => score(a) - score(b) || b.d.route_date.localeCompare(a.d.route_date)).map((r) => r.d);
  return { ...out, candidates: list, suggestion_first_name: !!(first && near.some((r) => score(r) === 0)), rk };
}

/* ------------------------------------------------------------------ DATABASE */

/* Completed, real deliveries a review could belong to. */
export async function deliveriesForReviews(db, { sinceDate }) {
  const { results = [] } = await db.prepare(
    `SELECT s.id AS route_stop_id, s.order_id, r.driver_id, r.route_date, o.customer_name, o.phone, d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE s.status = 'COMPLETE' AND r.route_date >= ?
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.status <> 'CANCELED'
        /* A part of an Operator split that collected nothing is not where the review is credited (split-order-1). */
        /* COALESCE, or an ordinary stop (no snapshot, or no visit.split) makes this NULL and NOT NULL drops it: every
           normal delivery vanished from review matching (maps-cost-1 gate on the combined head, 11/7). */
        AND NOT COALESCE(json_valid(s.operational_snapshot_json)
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.split'), 0) IN (1, 'true')
                 AND COALESCE(json_extract(s.operational_snapshot_json, '$.visit.final'), 0) IN (0, 'false'), 0)
      ORDER BY r.route_date DESC, s.stop_sequence ASC`
  ).bind(sinceDate).all().catch(() => ({ results: [] }));
  return results;
}

/* Erase the words of pasted reviews kept longer than 30 days. The match, the rating and the reviewer's name stay. */
export async function purgeReviewText(db, { now = Date.now() } = {}) {
  const cutoff = new Date(now - REVIEW_TEXT_KEEP_DAYS * 86400000).toISOString();
  const res = await db.prepare(
    `UPDATE review_events SET review_text = NULL
      WHERE source = ? AND review_text IS NOT NULL AND imported_at < ?`).bind(SOURCE, cutoff).run().catch(() => null);
  return Number((res && res.meta && res.meta.changes) || 0);
}

const reviewKey = (r) => 'paste:' + fnv1aHex(canonicalName(r.reviewer_name) + '|' + (r.rating === null ? 'x' : r.rating) + '|' +
  String(r.text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80));

/* Pasted text -> stored reviews -> matches (-> bonuses for the confident ones). Idempotent: a review already stored is reported
   as known and never touched, whatever its match has become since. */
export async function pasteReviews(db, text, { by = 'operator', now = Date.now() } = {}) {
  const ts = new Date(now).toISOString();
  const parsed = parseGoogleReviews(text, { now });
  await purgeReviewText(db, { now });
  const earliest = parsed.reviews.reduce((m, r) => (r.date && r.date < m ? r.date : m), businessDate(now));
  const deliveries = await deliveriesForReviews(db, { sinceDate: addDays(earliest, -(FAR_WINDOW_DAYS + 5)) });
  const out = { found: parsed.reviews.length, added: 0, known: 0, confident: 0, possible: 0, unmatched: 0, bonuses: 0, no_rating: 0, results: [] };
  for (const r of parsed.reviews) {
    const key = reviewKey(r);
    const dupe = await db.prepare(`SELECT e.id, m.id AS match_id, m.status, m.confidence FROM review_events e
        LEFT JOIN review_matches m ON m.review_event_id = e.id WHERE e.source = ? AND e.external_id = ?`).bind(SOURCE, key).first();
    if (dupe) { out.known += 1; out.results.push({ reviewer_name: r.reviewer_name, rating: r.rating, status: 'KNOWN', review_event_id: dupe.id, match_id: dupe.match_id }); continue; }
    if (!r.rating_known) out.no_rating += 1;
    const evId = newId('rvw');
    await db.prepare(
      `INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating, review_text, review_date, review_date_basis,
                                  raw_json, imported_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REAL', ?, ?)`
    ).bind(evId, SOURCE, key, r.reviewer_name, canonicalName(r.reviewer_name), r.rating, r.text || null, r.date,
      JSON.stringify({ pasted_by: by, date_words: r.date_words, date_precision_days: r.date_precision_days }), ts).run();
    out.added += 1;
    const m = matchReview(r, deliveries);
    const matchId = newId('rvm');
    const evidence = { reviewer_name: r.reviewer_name, why: m.why, tier: m.tier, candidates: m.candidates.slice(0, 8).map((c) => ({
      order_id: c.order_id, route_stop_id: c.route_stop_id, customer_name: c.customer_name, route_date: c.route_date, driver_name: c.driver_name })) };
    if (m.tier === 'CONFIDENT') {
      const c = m.pick;
      await db.prepare(
        `INSERT INTO review_matches (id, review_event_id, order_id, route_stop_id, driver_id, status, confidence, evidence_json, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, 'MATCHED', ?, ?, ?, ?)`
      ).bind(matchId, evId, c.order_id, c.route_stop_id, c.driver_id, m.confidence, JSON.stringify(evidence), ts, ts).run();
      out.confident += 1;
      let bonus = null;
      if (Number(r.rating) === 5) bonus = await bonusFor(db, matchId, { by, ts });
      if (bonus && bonus.created) out.bonuses += 1;
      out.results.push({ reviewer_name: r.reviewer_name, rating: r.rating, status: 'MATCHED', tier: 'CONFIDENT', match_id: matchId,
        customer_name: c.customer_name, order_id: c.order_id, bonus: bonus ? { created: !!bonus.created, blockers: (bonus.decision && bonus.decision.blockers) || [] } : null });
    } else {
      const pick = m.tier === 'POSSIBLE' ? m.pick : null;
      await db.prepare(
        `INSERT INTO review_matches (id, review_event_id, order_id, route_stop_id, driver_id, status, confidence, evidence_json, created_at)
         VALUES (?, ?, ?, ?, ?, 'NEEDS_REVIEW', ?, ?, ?)`
      ).bind(matchId, evId, pick ? pick.order_id : null, pick ? pick.route_stop_id : null, pick ? pick.driver_id : null,
        m.tier === 'POSSIBLE' ? m.confidence : 'NO_CANDIDATE', JSON.stringify(evidence), ts).run();
      if (m.tier === 'POSSIBLE') out.possible += 1; else out.unmatched += 1;
      out.results.push({ reviewer_name: r.reviewer_name, rating: r.rating, status: 'NEEDS_REVIEW', tier: m.tier, match_id: matchId,
        customer_name: pick ? pick.customer_name : null });
    }
  }
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'REVIEWS_PASTED', entityType: 'review_event', entityId: null,
    after: { found: out.found, added: out.added, known: out.known, confident: out.confident, possible: out.possible, unmatched: out.unmatched } }).catch(() => null);
  return out;
}

/* The bonus for one matched review, through the one rule (review-attribution.createBonus). */
async function bonusFor(db, matchId, { by, ts }) {
  const full = await db.prepare(
    `SELECT m.*, e.rating, e.review_date, e.confirmed_date, e.review_date_basis
       FROM review_matches m JOIN review_events e ON e.id = m.review_event_id WHERE m.id = ?`).bind(matchId).first();
  if (!full) return null;
  return createBonus(db, full, { newId, now: ts, actor: by, confirmedByPerson: true });
}

/* A person decides: THIS review is THAT delivery. Used for the one-tap confirm of a POSSIBLE match and for Bray's pick of a
   customer from the list. Returns { ok, bonus } or a refusal. */
export async function resolveReviewMatch(db, matchId, { routeStopId = null, orderId = null, by = 'operator', now = nowIso() } = {}) {
  const match = await db.prepare(`SELECT * FROM review_matches WHERE id = ?`).bind(matchId).first();
  if (!match) return { ok: false, code: 'NO_SUCH_REVIEW', message: 'No such review.' };
  let stop = null;
  if (routeStopId) {
    stop = await db.prepare(`SELECT s.id, s.order_id, r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`).bind(routeStopId).first();
  } else if (orderId) {
    stop = await db.prepare(
      `SELECT s.id, s.order_id, r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE s.order_id = ? AND s.status = 'COMPLETE' ORDER BY r.route_date DESC LIMIT 1`).bind(orderId).first();
  } else if (match.route_stop_id) {
    stop = await db.prepare(`SELECT s.id, s.order_id, r.driver_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.id = ?`).bind(match.route_stop_id).first();
  }
  if (!stop) return { ok: false, code: 'NO_SUCH_DELIVERY', message: 'Pick the delivery this review is for.' };
  await db.prepare(
    `UPDATE review_matches SET order_id = ?, route_stop_id = ?, driver_id = ?, status = 'MATCHED', confidence = 'OPERATOR_CONFIRMED',
            resolved_at = ?, resolved_by = ?, deferred_at = NULL WHERE id = ?`
  ).bind(stop.order_id, stop.id, stop.driver_id, now, by, matchId).run();
  const rating = await db.prepare(`SELECT e.rating FROM review_events e WHERE e.id = ?`).bind(match.review_event_id).first();
  const bonus = Number(rating && rating.rating) === 5 ? await bonusFor(db, matchId, { by, ts: now }) : null;
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'REVIEW_MATCH_RESOLVED', entityType: 'review_match', entityId: matchId,
    after: { stop: stop.id, driver: stop.driver_id, bonus: (bonus && bonus.bonus_id) || null, from: 'DAY_CLOSEOUT' } }).catch(() => null);
  return { ok: true, match_id: matchId, driver_id: stop.driver_id, bonus_created: !!(bonus && bonus.created),
    bonus_blockers: bonus && bonus.decision ? bonus.decision.blockers : [] };
}

/* "Not an HSF customer": the review is closed with no match and no bonus. */
export async function rejectReviewMatch(db, matchId, { by = 'operator', now = nowIso() } = {}) {
  const res = await db.prepare(
    `UPDATE review_matches SET status = 'REJECTED', resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'NEEDS_REVIEW'`
  ).bind(now, by, matchId).run();
  return { ok: true, changed: Number((res.meta && res.meta.changes) || 0) };
}

/* "Review later": it stays on the list and stops holding the close. */
export async function deferReviewMatch(db, matchId, { now = nowIso() } = {}) {
  await db.prepare(`UPDATE review_matches SET deferred_at = ? WHERE id = ? AND status = 'NEEDS_REVIEW'`).bind(now, matchId).run();
  return { ok: true };
}

/* THE LIST THAT STAYS OPEN: pasted reviews nobody has resolved, each with the deliveries Bray could pick. */
export async function unresolvedReviews(db, { now = Date.now() } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT m.id AS match_id, m.status, m.confidence, m.order_id, m.route_stop_id, m.deferred_at, m.evidence_json,
            e.reviewer_name, e.rating, e.review_date, e.review_text, e.raw_json,
            o.customer_name AS candidate_name, r.route_date AS candidate_date
       FROM review_matches m
       JOIN review_events e ON e.id = m.review_event_id
       LEFT JOIN orders o ON o.id = m.order_id
       LEFT JOIN route_stops s ON s.id = m.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
      WHERE e.source = ? AND m.status = 'NEEDS_REVIEW'
      ORDER BY e.imported_at DESC, m.created_at DESC LIMIT 60`).bind(SOURCE).all().catch(() => ({ results: [] }));
  if (!results.length) return [];
  const since = addDays(businessDate(now), -(FAR_WINDOW_DAYS + 10));
  const deliveries = await deliveriesForReviews(db, { sinceDate: since });
  return results.map((x) => {
    let meta = {}; try { meta = JSON.parse(x.raw_json || '{}'); } catch { meta = {}; }
    const m = matchReview({ reviewer_name: x.reviewer_name, date: x.review_date, date_precision_days: meta.date_precision_days || 0 }, deliveries);
    const possible = x.confidence === 'HOUSEHOLD_AND_NAME' && x.order_id;
    return {
      match_id: x.match_id, reviewer_name: x.reviewer_name, rating: x.rating === null ? null : Number(x.rating),
      date: x.review_date, date_words: meta.date_words || null, text: x.review_text || null,
      kind: possible ? 'POSSIBLE' : 'UNMATCHED', deferred: !!x.deferred_at,
      candidate: possible ? { order_id: x.order_id, route_stop_id: x.route_stop_id, customer_name: x.candidate_name, route_date: x.candidate_date } : null,
      choices: m.candidates.slice(0, 14).map((c) => ({ route_stop_id: c.route_stop_id, order_id: c.order_id, customer_name: c.customer_name,
        route_date: c.route_date, driver_name: c.driver_name }))
    };
  });
}
