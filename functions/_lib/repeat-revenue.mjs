/* REPEAT REVENUE 1 — who to ask for another delivery, and what happened when HSF asked.
 *
 * Design: docs/REPEAT_REVENUE_1_DESIGN.md. Owner defaults (2026-09-27): timing BOTH, no discount,
 * approval queue first. NOTHING HERE SENDS. HSF drafts; a person copies the words, sends them from
 * their own phone, and taps I SENT IT. HSF has no SMS system and no inbound replies, so every
 * reply (including STOP) is something a person records.
 *
 * One contact = one 10-digit phone. One opportunity per phone per season (1 July to 30 June).
 *
 * QUALIFYING PURCHASE: a COMPLETED production order with a real CHARGED revenue entry where money
 * actually arrived (amount > 0, received > 0). Make-goods, tips and unclassified over-payments
 * never qualify and never count as revenue. Past sales have no phone and can never be asked.
 *
 * WHEN (timing BOTH, whichever window contains today):
 *   ANNIVERSARY  the date they ordered in an earlier season, moved to this season, +/- 21 days.
 *   ELAPSED      last delivery + a per-package interval, for 30 days, inside the burn season
 *                (15 Oct to 28 Feb). The intervals are GUESSES until HSF has burn-rate data.
 *
 * NEVER ASK (checked in this order): opted out, wrong number, open service issue, money still
 * owed, an order already open or coming, last paid purchase more than 18 months ago, delivered in the
 * last 21 days, already asked or declined this season. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { normalizePhone } from './canonical.mjs';
import { customerSalutation, withoutEmDash, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const POLICY = {
  timing_mode: 'BOTH',
  anniversary_lead_days: 21,
  anniversary_trail_days: 21,
  elapsed_days: { FRESHMAN: 30, SOPHOMORE: 45, JUNIOR: 60, SENIOR: 90, CUSTOM: 60, MIXED: 60 },
  elapsed_window_days: 30,
  burn_season: ['10-15', '02-28'],
  min_days_since_delivery: 21,
  ebr_days: 540,
  attribution_days: 45,
  offer: 'NONE'
};

/* Calendar arithmetic on business dates: the shared helpers, never a UTC "today". */
import { addDays as addBusinessDays, daysBetween as businessDaysBetween } from './business-date.mjs';
const t = (d) => Date.parse(String(d).slice(0, 10) + 'T12:00:00Z');
export const daysBetween = (a, b) => businessDaysBetween(String(a).slice(0, 10), String(b).slice(0, 10));
const addDays = (d, n) => addBusinessDays(String(d).slice(0, 10), n);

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

/* Everything the rules need, in five reads. */
async function gather(db) {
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
  return { paid, open, recovery, owed, consent };
}

const key = (phone) => { const p = normalizePhone(phone); return p.length === 10 ? p : null; };

/* Judge every paid customer for `today`. Pure given the gathered rows. */
export function judge(rows, today, policy = POLICY) {
  const byPhone = new Map();
  for (const r of rows.paid) {
    const k = key(r.phone);
    if (!k) continue;
    const delivered = String(r.stop_date || r.pd_date || r.planned_date || r.requested_date || r.occurred_date).slice(0, 10);
    const ordered = String(r.ordered_at || r.created_at || delivered).slice(0, 10);
    const list = byPhone.get(k) || [];
    list.push({ order_id: r.id, entry_id: r.entry_id, name: r.customer_name, title: r.title,
      package: String(r.package || 'JUNIOR').toUpperCase(), delivered, ordered, revenue: Number(r.revenue_cents || 0) });
    byPhone.set(k, list);
  }
  const has = (list) => new Set(list.map((x) => key(x.phone)).filter(Boolean));
  const openPhones = has(rows.open), recoveryPhones = has(rows.recovery), owedPhones = has(rows.owed);
  const consentState = new Map();
  for (const c of rows.consent) consentState.set(c.phone_key, c.action);

  const season = seasonOf(today);
  const out = [];
  for (const [phone, list] of byPhone) {
    list.sort((a, b) => (a.delivered < b.delivered ? -1 : 1));
    const last = list[list.length - 1];
    const seasons = new Set(list.map((x) => seasonOf(x.delivered)));
    const since = daysBetween(last.delivered, today);
    const base = { phone_key: phone, season, anchor_order_id: last.order_id, evidence: 'APP_PAID',
      evidence_ref: last.entry_id, last_paid_date: last.delivered, last_package: last.package,
      last_amount_cents: last.revenue, seasons_bought: seasons.size, paid_orders: list.length,
      days_since_last: since, customer_name: last.name, title: last.title };

    let reason = null;
    const c = consentState.get(phone);
    if (c === 'OPT_OUT') reason = 'OPTED_OUT';
    else if (c === 'WRONG_NUMBER') reason = 'WRONG_NUMBER';
    else if (recoveryPhones.has(phone)) reason = 'OPEN_SERVICE_ISSUE';
    else if (owedPhones.has(phone)) reason = 'BALANCE_OWED';
    /* An order already open or coming is the customer answering before HSF asks. A delivery
       earlier this season does NOT stop the ask: the time-since-last-order model exists exactly
       for the customer who has burned through it. One ask per season still holds (derive). */
    else if (openPhones.has(phone)) reason = 'HAS_OPEN_ORDER';
    else if (since > policy.ebr_days) reason = 'OUTSIDE_18_MONTHS';
    else if (since < policy.min_days_since_delivery) reason = 'TOO_SOON';

    /* Both windows are computed even when one fires, so later analysis can compare them. */
    const priorOrders = list.filter((x) => seasonOf(x.ordered) !== season);
    const anniversaries = priorOrders.map((x) => inSeason(x.ordered.slice(5, 10), today)).sort();
    const ann = anniversaries.find((d) => daysBetween(d, today) <= policy.anniversary_trail_days) || null;
    const annOpen = ann ? addDays(ann, -policy.anniversary_lead_days) : null;
    const annClose = ann ? addDays(ann, policy.anniversary_trail_days) : null;
    const interval = policy.elapsed_days[last.package] || policy.elapsed_days.JUNIOR;
    const due = addDays(last.delivered, interval);
    const dueClose = addDays(due, policy.elapsed_window_days);
    const annNow = ann && today >= annOpen && today <= annClose;
    const elapsedNow = today >= due && today <= dueClose && inBurnSeason(today, policy.burn_season);
    const row = { ...base, anniversary_date: ann, elapsed_due_date: due };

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
const monthYear = (d) => new Date(t(d)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
export function whyWords(o) {
  return [
    'Last order: ' + (PKG[o.last_package] || o.last_package) + ', ' + monthYear(o.last_paid_date),
    o.seasons_bought > 1 ? 'Bought in ' + o.seasons_bought + ' seasons' : (o.paid_orders > 1 ? o.paid_orders + ' orders' : 'One order so far'),
    o.trigger_model === 'ANNIVERSARY' ? 'Timing: around when they ordered last season'
      : 'Timing: ' + o.days_since_last + ' days since their last delivery'
  ];
}

/* The words, rendered when read (the sender is whoever is signed in). Never guesses a name. */
export function draftFor(o, actor) {
  const sal = customerSalutation(o.customer_name, { title: o.title });
  if (!sal.ok) return { ok: false, blocker: 'LAST_NAME_NEEDED', words: LAST_NAME_NEEDED_WORDS };
  const middle = o.trigger_model === 'ANNIVERSARY'
    ? 'You ordered firewood from us around this time before, so I wanted to check whether you need another delivery this season.'
    : 'It has been a little while since your last delivery, so I wanted to check whether you need more firewood this season.';
  return { ok: true, text: withoutEmDash('Hi ' + sal.salutation + ', ' + senderPhrase(actor) + ' ' + middle) };
}

/* Bring the table in line with today's judgement. Idempotent; never touches a row a person acted
   on (SENT_MANUALLY, SKIPPED) except to attribute a conversion. Returns the judgement. */
export async function derive(db, today) {
  const rows = await gather(db);
  const judged = judge(rows, today);
  const season = seasonOf(today);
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
    } else if (cur.state === 'ELIGIBLE') {
      if (j.state === 'SUPPRESSED') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = ?, updated_at = ? WHERE id = ?`)
          .bind(j.suppress_reason, ts, cur.id));
      } else if (cur.window_closes_on && today > cur.window_closes_on && j.state !== 'ELIGIBLE') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'EXPIRED', updated_at = ? WHERE id = ?`).bind(ts, cur.id));
      } else if (j.state === 'ELIGIBLE') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET days_since_last = ?, anchor_order_id = ?, updated_at = ? WHERE id = ?`)
          .bind(j.days_since_last, j.anchor_order_id, ts, cur.id));
      }
    } else if (cur.state === 'SUPPRESSED' && cur.suppress_reason !== 'OPTED_OUT' && cur.suppress_reason !== 'WRONG_NUMBER' &&
               j.state === 'ELIGIBLE') {
      stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'ELIGIBLE', suppress_reason = NULL, updated_at = ? WHERE id = ?`)
        .bind(ts, cur.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await attribute(db, today);
  return judged;
}

/* A new order from a phone HSF asked, within 45 days of the ask, is that ask's reorder. Revenue is
   what actually arrived for it (never a tip, never an unclassified excess). */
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

export async function metrics(db, season) {
  const m = await db.prepare(
    `SELECT COUNT(*) AS opportunities,
            SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN response IS NOT NULL AND response != 'NO_REPLY' THEN 1 ELSE 0 END) AS replies,
            SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) AS reorders,
            COALESCE(SUM(COALESCE(converted_revenue_cents, 0)), 0) AS revenue
       FROM reorder_opportunities WHERE season = ? AND data_mode = 'PRODUCTION'`).bind(season).first();
  const sent = Number(m.sent || 0), reorders = Number(m.reorders || 0), revenue = Number(m.revenue || 0);
  return {
    season, opportunities: Number(m.opportunities || 0), messages_sent: sent, replies: Number(m.replies || 0),
    reorders, reorder_revenue_cents: revenue, reorder_revenue_display: dollarStringFromCents(revenue),
    conversion_rate: sent ? Math.round((reorders / sent) * 1000) / 10 : null,
    revenue_per_outreach_display: sent ? dollarStringFromCents(Math.round(revenue / sent)) : null
  };
}
