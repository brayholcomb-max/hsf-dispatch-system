/* CUSTOMER NOT HOME, PAYING LATER (pay-later-1, owner 2026-11-07).
 *
 * Alton Hixon (Hilger) and Bowman: the customer was not home, or wants to pay by Venmo later. The driver picks
 * "Customer not home / will pay later" and texts them the pay link. What HSF stores, and what it means:
 *
 *   payment_status.method  UNPAID, always. Nothing anywhere counts it as received: the ledger line is UNPAID with $0
 *                          received until a person records the money (MARK PAID / VERIFY_PAYMENT on MONEY).
 *   PAYMENT event          pay_later: true, payment_state: 'PAY_LATER', unpaid_reason: 'NOT_HOME_PAY_LATER'.
 *   NOTE PAY_LINK_SENT     the driver texted the pay link: `at`, `methods` offered (ZELLE, and VENMO only when the phone
 *                          has the official handle).
 *   NOTE PAY_ASK_SENT      his thank-you asked how they would like to pay.
 *
 * It is NOT an unpaid-at-the-door problem: no CRITICAL "Driver reported UNPAID", no "Unpaid delivery" card, not a
 * payment problem on the driver's scorecard. The Operator shows "Awaiting payment: link sent <time>" with the amount, and
 * if no payment is recorded within FOLLOW_UP_HOURS, Lyle (and Bray) get "Awaiting payment" with the reminder text.
 * Pure helpers and SQL fragments; no I/O. */

export const FOLLOW_UP_HOURS = 24;
export const PAY_LATER_STATE = 'PAY_LATER';

const payloadOf = (raw) => { try { return (typeof raw === 'string' ? JSON.parse(raw || '{}') : raw) || {}; } catch { return {}; } };

/* When this stop became "paying later" (its first pay-later PAYMENT or pay link), as a scalar subquery on `stopExpr`. */
export const payLaterAtSql = (stopExpr) =>
  `(SELECT MIN(c.server_received_at) FROM completion_events c WHERE c.route_stop_id = ${stopExpr}
     AND ((c.event_type = 'PAYMENT' AND c.event_payload_json LIKE '%"pay_later":true%')
          OR (c.event_type = 'NOTE' AND c.event_payload_json LIKE '%PAY_LINK_SENT%')))`;
/* When the driver first texted the pay link, as a scalar subquery. */
export const payLinkAtSql = (stopExpr) =>
  `(SELECT MIN(c.server_received_at) FROM completion_events c WHERE c.route_stop_id = ${stopExpr}
     AND c.event_type = 'NOTE' AND c.event_payload_json LIKE '%PAY_LINK_SENT%')`;

/* What the phone said, from completion_events rows {event_type, payload, at} oldest first. `pay_later` follows the LATEST
   payment (he came out and paid cash after all: no longer paying later). */
export function payLaterFacts(evs = []) {
  const pays = evs.filter((x) => x.event_type === 'PAYMENT').map((x) => payloadOf(x.payload));
  const last = pays[pays.length - 1] || null;
  const unpaid = !!last && String(last.method || '').toUpperCase() === 'UNPAID';
  const notes = evs.filter((x) => x.event_type === 'NOTE').map((x) => ({ p: payloadOf(x.payload), at: x.at }));
  const kind = (n) => String(n.p.kind || '').toUpperCase();
  const link = notes.find((n) => kind(n) === 'PAY_LINK_SENT');
  const ask = notes.find((n) => kind(n) === 'PAY_ASK_SENT');
  const payLater = unpaid && (last.pay_later === true || String(last.payment_state || '').toUpperCase() === PAY_LATER_STATE ||
    String(last.unpaid_reason || '').toUpperCase() === 'NOT_HOME_PAY_LATER');
  return {
    pay_later: payLater || (unpaid && !!link),
    link_sent_at: link ? (link.p.at || link.at || null) : null,
    link_methods: link && Array.isArray(link.p.methods) ? link.p.methods.map((m) => String(m).toUpperCase()) : [],
    asked_at: ask ? (ask.p.at || ask.at || null) : null
  };
}

/* "1:45 PM", Georgia time. */
export function clockWords(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(t));
}

/* "Sat, Nov 7 at 1:45 PM", Georgia time. */
export function dayClockWords(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(t));
  return day + ' at ' + clockWords(iso);
}
/* NOT HOME: ZELLE FIRST (owner 2026-11-07). The money line of Lyle's text to a customer who is paying later. */
export function zelleFirstLine(email) {
  return 'Zelle is easiest: ' + email + '. Cash works too.';
}

/* The Operator's words for one: "Awaiting payment: link sent 1:45 PM", or "Awaiting payment: paying later". */
export function awaitingWords({ linkSentAt = null } = {}) {
  return linkSentAt ? 'Awaiting payment: link sent ' + clockWords(linkSentAt) : 'Awaiting payment: paying later';
}
