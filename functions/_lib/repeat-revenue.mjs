/* REPEAT REVENUE 1 — who to ask for another delivery, and what happened when HSF asked.
 *
 * Design: docs/REPEAT_REVENUE_1_DESIGN.md. Owner defaults (2026-09-27): timing BOTH, no discount,
 * approval queue first. NOTHING HERE SENDS. HSF drafts; a person copies the words, sends them from
 * their own phone, and taps I SENT IT. HSF has no SMS system and no inbound replies, so every
 * reply (including STOP) is something a person records.
 *
 * One contact = one 10-digit phone. One opportunity per phone per season (1 July to 30 June).
 *
 * QUALIFYING PURCHASE, two kinds of evidence:
 *   APP_PAID        a COMPLETED production order with a real CHARGED revenue entry where money
 *                   actually arrived (amount > 0, received > 0).
 *   HISTORY_LINKED  a CONFIRMED purchase_evidence_links row (migration 0083, owner-approved): last
 *                   season's order form and a paid Revenue Track row, on the phone's identity. The
 *                   date is the REAL order date on the link row (never the 2026-08-29 import time).
 *                   LATER, REJECTED and SUGGESTED links never qualify; neither does a canceled, free
 *                   or unpaid ledger row. Revenue is min(due, paid): a tip is never revenue.
 * Make-goods, tips and unclassified over-payments never qualify and never count as revenue. Past
 * sales have no phone and can never be asked. One phone is ONE contact however many purchases and
 * kinds of evidence it has: an app-paid and linked customer is one opportunity, not two.
 *
 * WHEN (timing BOTH, whichever window contains today):
 *   ANNIVERSARY  OWNER RULE 2026-10-05: due 14 days BEFORE the anniversary of their LAST order
 *                (last season's order date moved to this season, minus 14 days), and only if they
 *                have not ordered again this season. The window stays open until 21 days after
 *                the anniversary, then the row expires unasked.
 *   ELAPSED      last delivery + a per-package interval, for 30 days, inside the burn season
 *                (15 Oct to 28 Feb). The intervals are GUESSES until HSF has burn-rate data.
 *
 * NEVER ASK (checked in this order): opted out, wrong number, the owner's ledger says no contact,
 * open service issue, money still owed, an order already open or coming, last paid purchase more
 * than 18 months ago, delivered in the last 21 days, already asked, skipped or expired this season.
 *
 * APPROVAL AND CADENCE (Repeat Revenue 2). The owner approves each draft (APPROVE / SKIP / HOLD);
 * only an APPROVED row can be marked sent. Per phone per season there is ONE initial ask and at
 * most ONE follow-up, 10 to 14 days later, only while there is no reply and no order. The limit is
 * held by the database, not by the screen: one opportunity row per (phone, season) and one
 * communication_events row per idempotency key ('repeat:<id>' and 'repeat:<id>:follow-up'), so a
 * third message can never be recorded, and nextMessage() drafts nothing after the second. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { normalizePhone } from './canonical.mjs';
import { customerSalutation, normalizeTitle, properFirstName, withoutEmDash, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const POLICY = {
  timing_mode: 'BOTH',
  /* Owner 2026-10-05: due 14 days before the anniversary of the last order (was 21). */
  anniversary_lead_days: 14,
  anniversary_trail_days: 21,
  elapsed_days: { FRESHMAN: 30, SOPHOMORE: 45, JUNIOR: 60, SENIOR: 90, CUSTOM: 60, MIXED: 60 },
  elapsed_window_days: 30,
  burn_season: ['10-15', '02-28'],
  min_days_since_delivery: 21,
  ebr_days: 540,
  attribution_days: 45,
  follow_up_after_days: 10,
  follow_up_until_days: 14,
  max_messages_per_season: 2,
  offer: 'NONE'
};

/* The owner's HOLD: the row stays in the season, out of the queue, until released. */
export const HOLD = 'OWNER_HOLD';
export const FOLLOW_UP_KEY = (id) => 'repeat:' + id + ':follow-up';

/* Calendar arithmetic on business dates: the shared helpers, never a UTC "today". */
import { addDays as addBusinessDays, daysBetween as businessDaysBetween, businessDate, businessDayOf } from './business-date.mjs';
/* THE GEORGIA DAY OF A STORED VALUE (ops-integrity-1). An order's created_at / source_timestamp and a
   text's sent_at are UTC instants: sliced, an order placed after 8 PM EDT had its anniversary (and so
   its reorder due day) a day late, and "days to order" counted a day too many. A bare date is kept. */
const day = (d) => businessDayOf(d) || String(d).slice(0, 10);
const t = (d) => Date.parse(day(d) + 'T12:00:00Z');
export const daysBetween = (a, b) => businessDaysBetween(day(a), day(b));
const addDays = (d, n) => addBusinessDays(day(d), n);

/* 2026-09-27 -> '2026-27'; 2027-02-01 -> '2026-27'. */
export function seasonOf(date) {
  const y = Number(String(date).slice(0, 4)), m = Number(String(date).slice(5, 7));
  const start = m >= 7 ? y : y - 1;
  return start + '-' + String(start + 1).slice(2);
}
/* A month-day moved into the season that contains `today`. */
function inSeason(mmdd, today) {
  const start = Number(seasonOf(today).slice(0, 4));
  const m = Number(mmdd.slice(0, 2));
  return (m >= 7 ? start : start + 1) + '-' + mmdd;
}
function inBurnSeason(date, [from, to]) {
  const md = String(date).slice(5, 10);
  return from <= to ? (md >= from && md <= to) : (md >= from || md <= to);
}

/* STOP, QUIT, END, REVOKE, OPT OUT, CANCEL, UNSUBSCRIBE (alone, as carriers treat them), and any
   clear request not to be texted. "Stop by at 2" is not an opt-out; "stop texting me" is. */
const KEYWORDS = new Set(['stop', 'stopall', 'quit', 'end', 'revoke', 'optout', 'opt out', 'cancel',
  'unsubscribe', 'remove', 'stop please', 'please stop']);
const PHRASES = [
  /\bstop\s+(texting|messaging|contacting|sending)\b/i, /\b(don'?t|do not|dont)\s+(text|message|contact)\b/i,
  /\bremove\s+me\b/i, /\btake\s+me\s+off\b/i, /\bunsubscribe\b/i, /\bopt\s*(me\s+)?out\b/i,
  /\bno\s+more\s+(texts|messages)\b/i, /\bleave\s+me\s+alone\b/i, /\bnot\s+interested\b/i,
  /\blose\s+my\s+number\b/i, /\bwrong\s+number\b/i
];
export function optOutFrom(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const bare = raw.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (KEYWORDS.has(bare)) return { scope: 'ALL_TEXT', method: 'REPLY_STOP', wrong_number: false };
  if (/\bwrong\s+number\b/i.test(raw)) return { scope: 'ALL_TEXT', method: 'REPLY_WORDS', wrong_number: true };
  if (PHRASES.some((p) => p.test(raw))) {
    return { scope: /\bnot\s+interested\b/i.test(raw) ? 'MARKETING_TEXT' : 'ALL_TEXT',
      method: 'REPLY_WORDS', wrong_number: false };
  }
  return null;
}

const OPEN_ORDER = `('NEW','ACKNOWLEDGED','ASSIGNED','SCHEDULED')`;
const OWED = `('UNPAID','PARTIAL','PAYMENT_UNKNOWN','AWAITING_CONFIRMATION')`;

/* Everything the rules need, in seven reads. */
export async function gather(db, season) {
  const { results: paid = [] } = await db.prepare(
    `SELECT o.id, o.phone, o.customer_name, o.title, o.package, o.created_at, o.requested_date, o.planned_date,
            (SELECT MIN(r.source_timestamp) FROM raw_order_sources r WHERE r.canonical_order_id = o.id) AS ordered_at,
            (SELECT MAX(rr.route_date) FROM route_stops s JOIN routes rr ON rr.id = s.route_id
              WHERE s.order_id = o.id AND s.status = 'COMPLETE') AS stop_date,
            (SELECT MAX(p.delivered_on) FROM past_deliveries p WHERE p.order_id = o.id) AS pd_date,
            e.id AS entry_id, e.occurred_date,
            CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END AS revenue_cents
       FROM orders o
       JOIN revenue_entries e ON e.status != 'VOID' AND e.data_mode = 'PRODUCTION'
            AND (e.order_id = o.id OR e.source_key = 'HSF-ORDER-' || o.id)
      WHERE o.order_status = 'COMPLETED' AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.practice_session_id IS NULL
        AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY'
        AND e.amount_cents > 0 AND e.received_cents > 0`).all();
  const { results: open = [] } = await db.prepare(
    `SELECT id, phone, created_at FROM orders
      WHERE order_status IN ${OPEN_ORDER} AND archived_at IS NULL
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL`).all();
  const { results: recovery = [] } = await db.prepare(
    `SELECT o.phone FROM service_recovery sr JOIN orders o ON o.id = sr.original_order_id
      WHERE sr.status IN ('OPEN','SCHEDULED') AND COALESCE(sr.data_mode, 'PRODUCTION') = 'PRODUCTION'`).all();
  const { results: owed = [] } = await db.prepare(
    `SELECT o.phone FROM revenue_entries e JOIN orders o ON o.id = e.order_id
      WHERE e.status IN ${OWED} AND e.data_mode = 'PRODUCTION'`).all();
  const { results: consent = [] } = await db.prepare(
    `SELECT phone_key, action, occurred_at FROM contact_consent_events
      WHERE data_mode = 'PRODUCTION' ORDER BY occurred_at`).all();
  /* Last season's paid purchases, owner-confirmed. Only CONFIRMED + owner_confirmed rows are read;
     the ledger row must say money arrived and was not canceled or free (checked again in judge). */
  const { results: linked = [] } = await db.prepare(
    `SELECT l.id AS link_id, l.phone_key, l.order_date, l.package, l.submission_key,
            (SELECT o.id FROM orders o WHERE o.id = l.submission_key) AS anchor_order_id,
            ci.canonical_name, ci.surname, ci.surname_missing,
            lr.ledger_date, lr.due_cents, lr.paid_cents, lr.canceled, lr.free, lr.no_contact
       FROM purchase_evidence_links l
       JOIN customer_identities ci ON ci.id = l.identity_id AND ci.phone_key = l.phone_key
       JOIN legacy_ledger_rows lr ON lr.fingerprint = l.ledger_fingerprint
      WHERE l.state = 'CONFIRMED' AND l.decision = 'YES' AND l.owner_confirmed = 1
        AND COALESCE(l.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND COALESCE(ci.data_mode, 'PRODUCTION') = 'PRODUCTION'`).all();
  /* This season's rows a person already acted on: one opportunity per phone per season. */
  const { results: seasonRows = [] } = season ? await db.prepare(
    `SELECT phone_key, state, sent_at FROM reorder_opportunities
      WHERE season = ? AND data_mode = 'PRODUCTION'`).bind(season).all() : { results: [] };
  return { paid, open, recovery, owed, consent, linked, seasonRows };
}

const key = (phone) => { const p = normalizePhone(phone); return p.length === 10 ? p : null; };
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '').slice(0, 10)) && Number.isFinite(t(d));
const PACKAGES = new Set(['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM', 'MIXED']);
export const packageOf = (p) => { const u = String(p || '').trim().toUpperCase(); return PACKAGES.has(u) ? u : 'UNKNOWN'; };

/* A linked purchase as the rules see it, or null when it does not qualify. Delivered date: the
   ledger's date when it is a real date 0 to 60 days after the order (the paid record), else the
   order date itself. The anniversary always uses the order date. */
export function linkedPurchase(r, policy = POLICY) {
  const ordered = day(r.order_date || '');
  if (!isDate(ordered) || ordered === '2026-08-29') return null;
  const paid = Number(r.paid_cents || 0), due = Number(r.due_cents || 0);
  if (!(paid > 0) || Number(r.canceled || 0) || Number(r.free || 0)) return null;
  const ld = day(r.ledger_date || '');
  const lag = isDate(ld) ? daysBetween(ordered, ld) : null;
  const delivered = lag !== null && lag >= 0 && lag <= 60 ? ld : ordered;
  return { order_id: r.anchor_order_id || null, entry_id: r.link_id, evidence: 'HISTORY_LINKED',
    name: r.canonical_name || null, title: null, surname: Number(r.surname_missing || 0) ? null : (r.surname || null),
    surname_missing: Number(r.surname_missing || 0) ? 1 : 0,
    package: packageOf(r.package), delivered, ordered, revenue: due > 0 ? Math.min(due, paid) : paid,
    no_contact: !!Number(r.no_contact || 0) };
}

/* Judge every paid customer for `today`. Pure given the gathered rows. */
export function judge(rows, today, policy = POLICY) {
  const byPhone = new Map();
  const appOrders = new Set();
  for (const r of rows.paid) {
    const k = key(r.phone);
    if (!k) continue;
    const delivered = day(r.stop_date || r.pd_date || r.planned_date || r.requested_date || r.occurred_date);
    const ordered = day(r.ordered_at || r.created_at || delivered);
    const list = byPhone.get(k) || [];
    list.push({ order_id: r.id, entry_id: r.entry_id, evidence: 'APP_PAID', name: r.customer_name, title: r.title,
      package: packageOf(r.package || 'JUNIOR'), delivered, ordered, revenue: Number(r.revenue_cents || 0) });
    appOrders.add(r.id);
    byPhone.set(k, list);
  }
  /* The same purchase is never counted twice: a link whose submission is an app-paid order adds
     nothing (the app record already proves it). */
  for (const r of rows.linked || []) {
    const k = key(r.phone_key);
    if (!k || (r.anchor_order_id && appOrders.has(r.anchor_order_id))) continue;
    const p = linkedPurchase(r, policy);
    if (!p) continue;
    const list = byPhone.get(k) || [];
    list.push(p);
    byPhone.set(k, list);
  }
  const has = (list) => new Set(list.map((x) => key(x.phone)).filter(Boolean));
  const openPhones = has(rows.open), recoveryPhones = has(rows.recovery), owedPhones = has(rows.owed);
  const consentState = new Map();
  for (const c of rows.consent) consentState.set(c.phone_key, c.action);
  const acted = new Map();
  for (const r of rows.seasonRows || []) {
    if (r.sent_at) acted.set(r.phone_key, 'ASKED_THIS_SEASON');
    else if (r.state === 'SKIPPED') acted.set(r.phone_key, 'SKIPPED_THIS_SEASON');
    else if (r.state === 'EXPIRED') acted.set(r.phone_key, 'EXPIRED_THIS_SEASON');
  }

  const season = seasonOf(today);
  const out = [];
  for (const [phone, list] of byPhone) {
    list.sort((a, b) => (a.delivered < b.delivered ? -1 : a.delivered > b.delivered ? 1 : 0));
    const last = list[list.length - 1];
    /* The name a person reads: the app's own customer record when there is one (the owner's
       precedence), else the identity the owner confirmed. Never invented. */
    const app = list.filter((x) => x.evidence === 'APP_PAID').pop();
    const linkedOne = list.filter((x) => x.evidence === 'HISTORY_LINKED').pop();
    const seasons = new Set(list.map((x) => seasonOf(x.delivered)));
    const since = daysBetween(last.delivered, today);
    const base = { phone_key: phone, season, anchor_order_id: last.order_id, evidence: last.evidence,
      evidence_ref: last.entry_id, evidence_kinds: [...new Set(list.map((x) => x.evidence))].sort(),
      last_paid_date: last.delivered, last_ordered_date: last.ordered, last_package: last.package,
      last_amount_cents: last.revenue, seasons_bought: seasons.size, paid_orders: list.length,
      days_since_last: since, customer_name: app ? app.name : last.name, title: app ? app.title : null,
      name_from: app ? 'APP' : 'IDENTITY', surname: linkedOne ? linkedOne.surname : null,
      surname_missing: !app && linkedOne ? linkedOne.surname_missing : 0 };

    let reason = null;
    const c = consentState.get(phone);
    if (c === 'OPT_OUT') reason = 'OPTED_OUT';
    else if (c === 'WRONG_NUMBER') reason = 'WRONG_NUMBER';
    else if (list.some((x) => x.no_contact)) reason = 'NO_CONTACT';
    else if (recoveryPhones.has(phone)) reason = 'OPEN_SERVICE_ISSUE';
    else if (owedPhones.has(phone)) reason = 'BALANCE_OWED';
    /* An order already open or coming is the customer answering before HSF asks. A delivery
       earlier this season does NOT stop the ask: the time-since-last-order model exists exactly
       for the customer who has burned through it. One ask per season still holds (below). */
    else if (openPhones.has(phone)) reason = 'HAS_OPEN_ORDER';
    else if (since > policy.ebr_days) reason = 'OUTSIDE_18_MONTHS';
    else if (since < policy.min_days_since_delivery) reason = 'TOO_SOON';
    else if (acted.has(phone)) reason = acted.get(phone);

    /* Both windows are computed even when one fires, so later analysis can compare them.
       THE ANNIVERSARY OF THE LAST ORDER (owner 2026-10-05), and only for a customer who has not
       ordered again this season: someone who already bought this season is not "due" by the
       calendar (the time-since-last-order model still covers a customer who has burned through). */
    const orderedThisSeason = list.some((x) => seasonOf(x.ordered) === season);
    const lastPrior = orderedThisSeason ? null
      : list.slice().sort((a, b) => (a.ordered < b.ordered ? 1 : a.ordered > b.ordered ? -1 : 0))[0] || null;
    const annCandidate = lastPrior ? inSeason(lastPrior.ordered.slice(5, 10), today) : null;
    const ann = annCandidate && daysBetween(annCandidate, today) <= policy.anniversary_trail_days ? annCandidate : null;
    const annOpen = ann ? addDays(ann, -policy.anniversary_lead_days) : null;
    const annClose = ann ? addDays(ann, policy.anniversary_trail_days) : null;
    const interval = policy.elapsed_days[last.package] || policy.elapsed_days.JUNIOR;
    const due = addDays(last.delivered, interval);
    const dueClose = addDays(due, policy.elapsed_window_days);
    const annNow = ann && today >= annOpen && today <= annClose;
    const elapsedNow = today >= due && today <= dueClose && inBurnSeason(today, policy.burn_season);
    const row = { ...base, anniversary_date: ann, elapsed_due_date: due, ordered_this_season: orderedThisSeason };

    if (reason) { out.push({ ...row, state: 'SUPPRESSED', suppress_reason: reason }); continue; }
    if (annNow || elapsedNow) {
      const model = annNow ? 'ANNIVERSARY' : 'ELAPSED';
      out.push({ ...row, state: 'ELIGIBLE', trigger_model: model,
        eligible_on: model === 'ANNIVERSARY' ? annOpen : due,
        window_closes_on: model === 'ANNIVERSARY' ? annClose : dueClose });
      continue;
    }
    const next = [annOpen && annOpen > today ? annOpen : null, due > today ? due : null].filter(Boolean).sort()[0] || null;
    out.push({ ...row, state: 'UPCOMING', next_date: next });
  }
  return out;
}

/* Business order, in words a person can check: around this time last season first (the most
   reliable signal), then customers who have bought in more seasons, then bigger last orders,
   then the most recent. No invented probabilities. */
export function rank(list) {
  return list.slice().sort((a, b) =>
    (a.trigger_model === b.trigger_model ? 0 : a.trigger_model === 'ANNIVERSARY' ? -1 : 1) ||
    (b.seasons_bought - a.seasons_bought) || (b.paid_orders - a.paid_orders) ||
    (b.last_amount_cents - a.last_amount_cents) || (a.days_since_last - b.days_since_last));
}

const PKG = { FRESHMAN: 'Freshman', SOPHOMORE: 'Sophomore', JUNIOR: 'Junior', SENIOR: 'Senior', CUSTOM: 'custom order', MIXED: 'mixed order' };
export const packageWords = (p) => PKG[p] || 'package not recorded';
const monthYear = (d) => new Date(t(d)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthDay = (d) => new Date(t(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const lastPurchaseMonth = (o) => (o.last_paid_date ? monthYear(o.last_paid_date) : null);
/* Same as last time; with no recorded package HSF suggests nothing and says so. */
export const suggestedPackage = (o) => (PKG[o.last_package] && o.last_package !== 'MIXED' ? o.last_package : null);

export function whyWords(o) {
  return [
    /* OWNER 10/13: the past package is not shown; last season's package read wrong for customers. Month only. */
    'Last order: ' + monthYear(o.last_paid_date),
    o.seasons_bought > 1 ? 'Bought in ' + o.seasons_bought + ' seasons' : (o.paid_orders > 1 ? o.paid_orders + ' orders' : 'One order so far'),
    o.trigger_model === 'ANNIVERSARY'
      ? 'Timing: due 14 days before ' + (o.anniversary_date ? monthDay(o.anniversary_date) : 'the date') + ', when they ordered last season'
      : 'Timing: ' + o.days_since_last + ' days since their last delivery'
  ];
}

/* Why this customer may be asked, in words the owner can check against his own memory: the proof
   of the paid purchase, the timing, and that every rule is clear. */
export function reasonWords(o) {
  const kinds = Array.isArray(o.evidence_kinds) ? o.evidence_kinds : [o.evidence];
  const proof = kinds.includes('APP_PAID') && kinds.includes('HISTORY_LINKED')
    ? 'in the app, and last season\'s order form and paid ledger agree'
    : kinds.includes('HISTORY_LINKED')
      ? 'order form and your paid ledger agree (you confirmed the match)'
      : 'in the app';
  const timing = o.trigger_model === 'ANNIVERSARY'
    ? 'Last season they ordered around ' + (o.anniversary_date ? monthDay(o.anniversary_date) : 'this time') +
      '; due from 14 days before that' + (o.anniversary_date ? ' (' + monthDay(addDays(o.anniversary_date, -POLICY.anniversary_lead_days)) + ')' : '') +
      ', and they have not ordered again this season.'
    : o.days_since_last + ' days since their last delivery.';
  /* OWNER 10/13: no package words here (last season's package read wrong); 'firewood' only. */
  return 'Paid for firewood in ' +
    monthYear(o.last_paid_date) + ', ' + proof + '. ' + timing + ' Clear to ask: nothing owed, no open order or ' +
    'service issue, no stop request, bought within 18 months, not asked this season.';
}

/* "Mr. Smith" (or a title somebody recorded), never invented; a first name only when no surname is known.
   The app's own customer record: its name, parsed by the one salutation rule.
   A linked identity (migration 0083): the SURNAME the owner confirmed. An identity flagged
   surname_missing is LAST NAME NEEDED even when its name has two words: the importer found no
   surname it could stand behind, so none is read out of the name here either. */
/* The importer stores surnames lower-cased (a match key). The spelling a customer reads comes from
   their own name when it carries that surname; a surname typed in one case is title-cased. */
const oneCase = (w) => (w === w.toLowerCase() || w === w.toUpperCase()
  ? w.toLowerCase().replace(/(^|[\s\-'\u2019])([a-z])/g, (m, p, c) => p + c.toUpperCase()) : w);
/* A FIRST NAME ONLY WHEN NO SURNAME IS KNOWN (owner rule 2026-10-03, "Miss Nancy", in
   customer-name.mjs). Since that rule, customerSalutation answers a one-word name with the first
   name (ok, firstNameOnly, lastName null). Here a surname the owner confirmed always wins over a
   first name, and an identity whose surname the importer could not stand behind may be greeted by
   a one-word first name but never by a surname read out of a longer name. */
export function salutationFor(o) {
  /* A confirmed surname is used with a title somebody RECORDED, or with the Mr./Ms. an obviously gendered
     first name earns (owner rule 2026-10-12, customer-name.mjs). Any other first name stays the first
     name alone, or LAST NAME NEEDED when the order has none. */
  const bySurname = (s) => {
    if (normalizeTitle(o.title)) return customerSalutation(normalizeTitle(o.title) + ' ' + oneCase(String(s).trim()));
    const base = customerSalutation(o.customer_name);
    return base.ok && base.firstNameOnly && !base.lastName && !base.title
      ? customerSalutation(base.salutation + ' ' + oneCase(String(s).trim()))
      : base;
  };
  if (o.name_from === 'IDENTITY') {
    if (Number(o.surname_missing || 0) || !o.surname) {
      const first = customerSalutation(o.customer_name, { title: o.title });
      /* A title read from the first name needs a surname HSF stands behind; this identity has none, so
         it is greeted by the first name alone. */
      if (first.ok && first.inferred) return customerSalutation(properFirstName(o.customer_name));
      return first.ok && first.firstNameOnly ? first : customerSalutation('');
    }
    const own = customerSalutation(o.customer_name, { title: o.title });
    if (own.ok && own.lastName && own.lastName.toLowerCase() === String(o.surname).trim().toLowerCase()) return own;
    return bySurname(o.surname);
  }
  const sal = customerSalutation(o.customer_name, { title: o.title });
  if (sal.ok && !sal.firstNameOnly) return sal;
  if (o.surname) {
    const alt = bySurname(o.surname);
    if (alt.ok) return alt;
  }
  return sal;
}

/* THE REORDER GREETING (owner 2026-10-05; REORDER TEXTS ONLY, by the owner's decision the same
   night: every other customer template keeps live main's customer-name.mjs behavior unchanged).
     surname known                                "Hi Mr. Smith"   (a stored title is kept)
     first name only, stored Mr.                  "Hey Mr. Cassius"
     first name only, stored Ms. / Mrs. / Miss    "Hey Ms. Nancy"
     first name only, no reliable title           "Hey Nancy"      (a first name with no surname is never
                                                                    given a title; surname + obvious first
                                                                    name is "Hi Mr. Smith", 2026-10-12)
     nothing usable                               null             (LAST NAME NEEDED, no draft)
   Only a title somebody STORED counts (the order's title, or one typed into the name); a Dr. or
   anything else on a first name reads as the first name alone. */
export function reorderGreeting(o) {
  const sal = salutationFor(o);
  if (!sal.ok || !sal.salutation) return null;
  if (!sal.firstNameOnly) return { greeting: 'Hi ' + sal.salutation, who: sal.salutation };
  const first = String(sal.salutation).replace(/^(Mr\.|Mrs\.|Ms\.|Miss|Dr\.)\s+/, '');
  const stored = normalizeTitle(o && o.title) || normalizeTitle(String((o && o.customer_name) || '').trim().split(/\s+/)[0]);
  const t = stored === 'Mr.' ? 'Mr.' : (['Mrs.', 'Ms.', 'Miss'].includes(stored) ? 'Ms.' : null);
  const who = t ? t + ' ' + first : first;
  return { greeting: 'Hey ' + who, who };
}

/* EVERY REORDER TEXT ENDS WITH THE WEBSITE, ON ITS OWN LAST LINE (owner 2026-10-08), so a past
   customer can order there. Exact domain, no em dash. */
export const REORDER_WEBSITE = 'highschoolfirewood.com';
export const REORDER_WEBSITE_LINE = 'Order anytime at ' + REORDER_WEBSITE;
const withWebsite = (body) => withoutEmDash(body) + '\n\n' + REORDER_WEBSITE_LINE;

/* The words, rendered when read (the sender is whoever is signed in). Never guesses a name. */
export function draftFor(o, actor) {
  const g = reorderGreeting(o);
  if (!g) return { ok: false, blocker: 'LAST_NAME_NEEDED', words: LAST_NAME_NEEDED_WORDS };
  const middle = o.trigger_model === 'ANNIVERSARY'
    ? 'You ordered firewood from us around this time before, so I wanted to check whether you need another delivery this season.'
    : 'It has been a little while since your last delivery, so I wanted to check whether you need more firewood this season.';
  return { ok: true, text: withWebsite(g.greeting + ', ' + senderPhrase(actor) + ' ' + middle) };
}

/* The one follow-up. Same greeting and sender rule, no discount, no pressure. */
export function followUpDraftFor(o, actor) {
  const g = reorderGreeting(o);
  if (!g) return { ok: false, blocker: 'LAST_NAME_NEEDED', words: LAST_NAME_NEEDED_WORDS };
  return { ok: true, text: withWebsite(g.greeting + ', ' + senderPhrase(actor) +
    ' Just following up on my earlier text in case you would like another firewood delivery this season. No problem at all if not.') };
}

/* WHAT MAY BE DRAFTED NEXT for one opportunity: the initial ask, the one follow-up, or nothing.
   Pure. `o` carries the row plus follow_up_at (from its communication_events row) and
   current_reason (today's suppression for the phone, if any). The count is the rule: after two
   messages in a season nothing is ever drafted again. */
export function nextMessage(o, today, policy = POLICY) {
  const sent = (o.sent_at ? 1 : 0) + (o.follow_up_at ? 1 : 0);
  if (sent >= policy.max_messages_per_season) return { kind: null, why: 'LIMIT_REACHED' };
  if (!o.sent_at) {
    return o.state === 'ELIGIBLE' || o.state === 'APPROVED' ? { kind: 'INITIAL' } : { kind: null, why: o.state };
  }
  if (o.state !== 'SENT_MANUALLY') return { kind: null, why: o.state };
  if (o.response) return { kind: null, why: 'REPLIED' };
  if (o.converted_order_id) return { kind: null, why: 'ORDERED' };
  if (o.current_reason && o.current_reason !== 'ASKED_THIS_SEASON') return { kind: null, why: o.current_reason };
  const sentOn = businessDate(Date.parse(o.sent_at));
  if (seasonOf(sentOn) !== seasonOf(today)) return { kind: null, why: 'SEASON_OVER' };
  const d = daysBetween(sentOn, today);
  const opens = addDays(sentOn, policy.follow_up_after_days), closes = addDays(sentOn, policy.follow_up_until_days);
  if (d < policy.follow_up_after_days) return { kind: null, why: 'NOT_YET', opens_on: opens, closes_on: closes };
  if (d > policy.follow_up_until_days) return { kind: null, why: 'FOLLOW_UP_WINDOW_PASSED' };
  return { kind: 'FOLLOW_UP', opens_on: opens, closes_on: closes };
}

/* Rows a person has not acted on yet. HOLD is an ELIGIBLE row the owner parked (blocker). */
const LIVE = new Set(['ELIGIBLE', 'APPROVED']);
const PERMANENT = new Set(['OPTED_OUT', 'WRONG_NUMBER', 'NO_CONTACT']);

/* Bring the table in line with today's judgement. Idempotent; never touches a row a person acted
   on (SENT_MANUALLY, SKIPPED) except to attribute a conversion. An APPROVED row that is no longer
   askable (they ordered, opted out, owe money) is suppressed like an ELIGIBLE one; if it becomes
   askable again it comes back ELIGIBLE and needs approving again. Returns the judgement. */
export async function derive(db, today) {
  const season = seasonOf(today);
  const rows = await gather(db, season);
  const judged = judge(rows, today);
  const { results: existing = [] } = await db.prepare(
    `SELECT * FROM reorder_opportunities WHERE season = ? AND data_mode = 'PRODUCTION'`).bind(season).all();
  const have = new Map(existing.map((r) => [r.phone_key, r]));
  const ts = nowIso();
  const stmts = [];
  for (const j of judged) {
    const cur = have.get(j.phone_key);
    if (!cur) {
      if (j.state !== 'ELIGIBLE') continue;
      stmts.push(db.prepare(
        `INSERT INTO reorder_opportunities
           (id, phone_key, season, anchor_order_id, evidence, evidence_ref, state, trigger_model,
            eligible_on, window_closes_on, anniversary_date, elapsed_due_date, last_paid_date, last_package,
            last_amount_cents, seasons_bought, paid_orders, days_since_last, policy_json, data_mode, created_at, updated_at)
         VALUES (?,?,?,?,?,?,'ELIGIBLE',?,?,?,?,?,?,?,?,?,?,?,?, 'PRODUCTION', ?, ?)
         ON CONFLICT (phone_key, season, data_mode) DO NOTHING`
      ).bind(newId('rro'), j.phone_key, season, j.anchor_order_id, j.evidence, j.evidence_ref, j.trigger_model,
        j.eligible_on, j.window_closes_on, j.anniversary_date, j.elapsed_due_date, j.last_paid_date, j.last_package,
        j.last_amount_cents, j.seasons_bought, j.paid_orders, j.days_since_last, JSON.stringify(POLICY), ts, ts));
    } else if (LIVE.has(cur.state) && !cur.sent_at) {
      if (j.state === 'SUPPRESSED') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = ?, updated_at = ? WHERE id = ?`)
          .bind(j.suppress_reason, ts, cur.id));
      } else if (cur.window_closes_on && today > cur.window_closes_on && j.state !== 'ELIGIBLE') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'EXPIRED', updated_at = ? WHERE id = ?`).bind(ts, cur.id));
      } else if (j.state === 'ELIGIBLE') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET days_since_last = ?, anchor_order_id = ?, updated_at = ? WHERE id = ?`)
          .bind(j.days_since_last, j.anchor_order_id, ts, cur.id));
      }
    } else if (cur.state === 'SUPPRESSED' && !cur.sent_at && !PERMANENT.has(cur.suppress_reason) && j.state === 'ELIGIBLE') {
      stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'ELIGIBLE', suppress_reason = NULL, updated_at = ? WHERE id = ?`)
        .bind(ts, cur.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await attribute(db, today);
  return judged;
}

/* A new order from a phone HSF asked, within 45 days of the ask, is that ask's reorder. Revenue is
   what actually arrived for it (never a tip, never an unclassified excess), so it stays 0 until the
   order is paid and is filled in on the next read after it is. */
export async function attribute(db, today) {
  const { results: sent = [] } = await db.prepare(
    `SELECT id, phone_key, sent_at, converted_order_id FROM reorder_opportunities
      WHERE data_mode = 'PRODUCTION' AND sent_at IS NOT NULL
        AND (converted_order_id IS NULL OR COALESCE(converted_revenue_cents, 0) = 0)`).all();
  if (!sent.length) return;
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.phone, o.package, o.created_at,
            (SELECT COALESCE(SUM(CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END), 0)
               FROM revenue_entries e WHERE e.order_id = o.id AND e.status != 'VOID' AND e.data_mode = 'PRODUCTION'
                 AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY') AS revenue
       FROM orders o
      WHERE o.order_status NOT IN ('CANCELED','VOID') AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.practice_session_id IS NULL AND o.created_at >= ?`
  ).bind(sent.map((s) => s.sent_at).sort()[0]).all();
  const ts = nowIso();
  const stmts = [];
  for (const s of sent) {
    const match = orders.filter((o) => key(o.phone) === s.phone_key && o.created_at >= s.sent_at &&
      daysBetween(s.sent_at, o.created_at) <= POLICY.attribution_days)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
    if (!match) continue;
    stmts.push(db.prepare(
      `UPDATE reorder_opportunities SET converted_order_id = ?, converted_at = ?, days_to_order = ?,
              converted_package = ?, converted_revenue_cents = ?, updated_at = ? WHERE id = ?`
    ).bind(match.id, match.created_at, daysBetween(s.sent_at, match.created_at), match.package,
      Number(match.revenue || 0), ts, s.id));
  }
  if (stmts.length) await db.batch(stmts);
}

/* MEASUREMENT, per opportunity: eligible -> approved -> sent (and followed up) -> replied ->
   ordered -> delivered -> paid -> reorder revenue. Everything is read from what is stored: the
   opportunity row, its follow-up message, and the converted order's own delivery and money
   records (the order is the authority; nothing is copied that could drift). No name, no phone. */
export async function measurement(db, season) {
  const { results = [] } = await db.prepare(
    `SELECT r.id, r.state, r.evidence, r.trigger_model, r.suppress_reason, r.blocker, r.created_at AS eligible_at,
            r.approved_at, r.sent_at, f.occurred_at AS follow_up_at, r.response, r.response_at,
            r.converted_order_id, r.converted_at, r.converted_package, r.converted_revenue_cents,
            o.order_status AS converted_status,
            (SELECT MAX(rr.route_date) FROM route_stops s JOIN routes rr ON rr.id = s.route_id
              WHERE s.order_id = o.id AND s.status = 'COMPLETE') AS stop_date,
            (SELECT MAX(p.delivered_on) FROM past_deliveries p WHERE p.order_id = o.id) AS pd_date,
            (SELECT COALESCE(SUM(CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END), 0)
               FROM revenue_entries e WHERE e.order_id = o.id AND e.status != 'VOID' AND e.data_mode = 'PRODUCTION'
                 AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY') AS paid_cents
       FROM reorder_opportunities r
       LEFT JOIN communication_events f ON f.idempotency_key = 'repeat:' || r.id || ':follow-up'
       LEFT JOIN orders o ON o.id = r.converted_order_id
      WHERE r.season = ? AND r.data_mode = 'PRODUCTION'
      ORDER BY r.created_at, r.id`).bind(season).all();
  return results.map((r) => {
    const paid = Number(r.paid_cents || 0) > 0;
    const deliveredOn = r.stop_date || r.pd_date || null;
    return {
      id: r.id, state: r.state, evidence: r.evidence, trigger_model: r.trigger_model,
      on_hold: r.blocker === HOLD, suppress_reason: r.suppress_reason,
      eligible_at: r.eligible_at, approved_at: r.approved_at, sent_at: r.sent_at, follow_up_at: r.follow_up_at,
      messages_sent: (r.sent_at ? 1 : 0) + (r.follow_up_at ? 1 : 0),
      replied: !!(r.response && r.response !== 'NO_REPLY'), response: r.response, response_at: r.response_at,
      ordered: !!r.converted_order_id, converted_order_id: r.converted_order_id, ordered_at: r.converted_at,
      delivered: !!r.converted_order_id && (r.converted_status === 'COMPLETED' || !!deliveredOn), delivered_on: deliveredOn,
      paid: !!r.converted_order_id && paid,
      reorder_revenue_cents: r.converted_order_id && paid ? Number(r.converted_revenue_cents || 0) : 0
    };
  });
}

/* The season in one read: how many were eligible, approved, sent, followed up, replied, ordered,
   delivered and paid, and the reorder revenue that actually arrived. */
export function funnelOf(rows) {
  const n = (f) => rows.filter(f).length;
  const revenue = rows.reduce((a, r) => a + r.reorder_revenue_cents, 0);
  return {
    eligible: rows.length, approved: n((r) => !!r.approved_at), sent: n((r) => !!r.sent_at),
    followed_up: n((r) => !!r.follow_up_at), replied: n((r) => r.replied), ordered: n((r) => r.ordered),
    delivered: n((r) => r.delivered), paid: n((r) => r.paid), skipped: n((r) => r.state === 'SKIPPED'),
    on_hold: n((r) => r.on_hold && LIVE.has(r.state)), suppressed: n((r) => r.state === 'SUPPRESSED'),
    expired: n((r) => r.state === 'EXPIRED'),
    reorder_revenue_cents: revenue, reorder_revenue_display: dollarStringFromCents(revenue)
  };
}

export async function metrics(db, season) {
  const rows = await measurement(db, season);
  const f = funnelOf(rows);
  const sent = f.sent, reorders = f.ordered, revenue = f.reorder_revenue_cents;
  return {
    season, opportunities: f.eligible, messages_sent: sent, follow_ups_sent: f.followed_up, replies: f.replied,
    reorders, reorder_revenue_cents: revenue, reorder_revenue_display: dollarStringFromCents(revenue),
    conversion_rate: sent ? Math.round((reorders / sent) * 1000) / 10 : null,
    revenue_per_outreach_display: sent ? dollarStringFromCents(Math.round(revenue / sent)) : null,
    funnel: f
  };
}
