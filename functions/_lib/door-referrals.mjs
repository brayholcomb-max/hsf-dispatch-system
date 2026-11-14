/* A FRIEND NAMED AT THE DOOR IS THE DRIVER'S REFERRAL (review-ref-1, owner Bray 2026-11-14).
 *
 * Bray's answers: "YES credit the driver: a friend a driver captures at the door counts as that driver's referral and
 * shows on the driver's own progress in the Driver app (referrals captured, referrals that ordered) so it's a clear way
 * for the guys to level up; pin the resulting order to that driver per the referral rules if it's a match by phone; keep
 * pay changes OUT (just count + show; Bray decides bonus later)."
 *
 *   THE LEAD      the driver's REFERRAL_ASK note with a name and a 10-digit number is a REFERRAL_LEAD on the referring
 *                 customer's order, body { via: 'DOOR', via_driver_id } (referral-followup.mjs doorLeadStatement).
 *   THE CLAIM     an open order (NEW or ACKNOWLEDGED, not on a live route, no driver already named) whose phone is a door
 *                 lead's number, created after the lead, and not the referrer's own number, gets
 *                 orders.preferred_driver_id = that driver and a note starting DOOR_REFERRAL_NOTE. From then on the
 *                 referral rules apply as for any referred order (referral-pins.mjs: pinned to him when he drives, a
 *                 blocking card when he does not, REFERRED BY sticker). The owner's word wins: an order that already
 *                 names a driver is never touched, and a person can change the note or the driver on the order sheet.
 *                 The lead is closed as ORDERED (Lyle does not text a friend who already ordered).
 *   NO PAY        referral-bonus.mjs leaves door referrals out of the bonus while DOOR_REFERRALS_PAID is false.
 *   THE COUNT     per driver: friends named at the door (a YES with a name, numbers or not), how many of them ordered, how
 *                 many of those were delivered. His own numbers only.
 *
 * When: the claim runs where referrals are read (the Operator's REFERRED BY read, the day's planning inputs, the driver's
 * own count). It is one bounded read (the door leads, then the open orders) and a guarded UPDATE; a failure claims
 * nothing and never fails the caller. Practice and test data are never claimed. */
import { phoneKey } from './review-lineage.mjs';
import { nowIso, audit } from './db.mjs';
import { businessDayOf } from './business-date.mjs';
import { REFERRAL_LEAD } from './referral-followup.mjs';

export const DOOR_REFERRAL_NOTE = 'Door referral';
/* OWNER 11/14: count and show, no money yet. Flip only on Bray's word. */
export const DOOR_REFERRALS_PAID = false;
export const LEAD_ORDERED = 'ORDERED';

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const first = (n) => String(n || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || '';

/* Every door lead: { lead_id, referrer_order_id, referrer_name, referrer_pk, driver_id, driver_name, name, pk, at, status }. */
export async function doorLeads(db, { driverId = null } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.order_id, c.body_text, c.status, c.occurred_at, o.customer_name, o.phone AS referrer_phone
       FROM communication_events c JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.body_text LIKE '%"via":"DOOR"%'
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL`
  ).bind(REFERRAL_LEAD).all().catch(() => ({ results: [] }));
  const out = [];
  for (const r of results) {
    const b = parse(r.body_text);
    if (b.via !== 'DOOR' || !b.via_driver_id) continue;
    if (driverId && b.via_driver_id !== driverId) continue;
    const pk = b.phone_key || phoneKey(b.phone);
    if (!pk) continue;
    out.push({ lead_id: r.id, referrer_order_id: r.order_id, referrer_name: r.customer_name || '', referrer_pk: phoneKey(r.referrer_phone),
      driver_id: b.via_driver_id, name: b.name || '', pk, at: r.occurred_at, status: r.status });
  }
  return out;
}

/* THE CLAIM. Returns [{ order_id, driver_id, lead_id }] of what it pinned this time. */
export async function claimDoorReferrals(db, { now = nowIso() } = {}) {
  const claimed = [];
  try {
    const leads = await doorLeads(db);
    if (!leads.length) return claimed;
    const byPk = new Map();
    for (const l of leads.sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      if (!byPk.has(l.pk)) byPk.set(l.pk, l);   // the first driver to name this friend
    }
    const { results: open = [] } = await db.prepare(
      `SELECT o.id, o.phone, o.created_at FROM orders o
        WHERE o.preferred_driver_id IS NULL AND o.archived_at IS NULL
          AND UPPER(COALESCE(o.order_status, '')) IN ('NEW', 'ACKNOWLEDGED')
          AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                           WHERE s.order_id = o.id AND s.status <> 'CANCELED' AND r.status = 'APPROVED')`
    ).all().catch(() => ({ results: [] }));
    for (const o of open) {
      const pk = phoneKey(o.phone);
      const lead = pk ? byPk.get(pk) : null;
      if (!lead || lead.referrer_order_id === o.id || lead.referrer_pk === pk) continue;
      /* The friend ordered AFTER the driver named them; an older order was not this referral. */
      if (String(o.created_at || '') < String(lead.at || '')) continue;
      const drv = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`).bind(lead.driver_id).first().catch(() => null);
      if (!drv) continue;
      const note = DOOR_REFERRAL_NOTE + ': ' + (first(drv.display_name) || 'the driver') + ' asked ' +
        (lead.referrer_name || 'a customer') + ' at the door';
      const res = await db.prepare(
        `UPDATE orders SET preferred_driver_id = ?, preferred_driver_note = ?, updated_at = ?
          WHERE id = ? AND preferred_driver_id IS NULL`).bind(lead.driver_id, note, now, o.id).run();
      if (!Number((res && res.meta && res.meta.changes) || 0)) continue;
      const lb = parse((await db.prepare(`SELECT body_text FROM communication_events WHERE id = ?`).bind(lead.lead_id).first().catch(() => null) || {}).body_text);
      await db.prepare(`UPDATE communication_events SET status = ?, body_text = ? WHERE id = ? AND status = 'OPEN'`)
        .bind(LEAD_ORDERED, JSON.stringify({ ...lb, ordered_order_id: o.id, ordered_at: now }), lead.lead_id).run().catch(() => null);
      await audit(db, { actorType: 'SYSTEM', actorId: 'DOOR_REFERRAL', action: 'DOOR_REFERRAL_CLAIMED', entityType: 'order', entityId: o.id,
        after: { preferred_driver_id: lead.driver_id, lead_id: lead.lead_id, referrer_order_id: lead.referrer_order_id } }).catch(() => null);
      claimed.push({ order_id: o.id, driver_id: lead.driver_id, lead_id: lead.lead_id });
    }
  } catch { /* nothing claimed */ }
  return claimed;
}

/* HIS OWN NUMBERS: { named, ordered, delivered, recent: [{ friend, day, ordered }] }. `named` counts every yes at the door
   that named somebody (with or without a number), one per stop. */
export async function driverReferralCounts(db, driverId) {
  const out = { named: 0, ordered: 0, delivered: 0, recent: [] };
  if (!driverId) return out;
  const { results: notes = [] } = await db.prepare(
    `SELECT ce.route_stop_id, ce.event_payload_json, ce.client_created_at, ce.server_received_at
       FROM completion_events ce JOIN route_stops s ON s.id = ce.route_stop_id JOIN routes r ON r.id = s.route_id
      WHERE r.driver_id = ? AND ce.event_type = 'NOTE' AND ce.event_payload_json LIKE '%REFERRAL_ASK%'
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL
      ORDER BY ce.server_received_at`
  ).bind(driverId).all().catch(() => ({ results: [] }));
  const byStop = new Map();
  for (const n of notes) {
    const p = parse(n.event_payload_json);
    if (String(p.kind || '').toUpperCase() !== 'REFERRAL_ASK' || String(p.answer || '').toUpperCase() !== 'YES') continue;
    const who = String(p.who || '').trim();
    if (!who) continue;
    byStop.set(n.route_stop_id, { friend: who, at: n.client_created_at || n.server_received_at });
  }
  out.named = byStop.size;
  const { results: orders = [] } = await db.prepare(
    `SELECT id, order_status, created_at FROM orders
      WHERE preferred_driver_id = ? AND preferred_driver_note LIKE ? AND archived_at IS NULL
        AND UPPER(COALESCE(order_status, '')) NOT IN ('CANCELED', 'CANCELLED', 'VOID')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL`
  ).bind(driverId, DOOR_REFERRAL_NOTE + '%').all().catch(() => ({ results: [] }));
  out.ordered = orders.length;
  out.delivered = orders.filter((o) => String(o.order_status).toUpperCase() === 'COMPLETED').length;
  const orderedLeads = new Set((await doorLeads(db, { driverId })).filter((l) => l.status === LEAD_ORDERED).map((l) => first(l.name).toLowerCase()));
  out.recent = [...byStop.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 5)
    .map((x) => ({ friend: first(x.friend), day: businessDayOf(x.at) || null, ordered: orderedLeads.has(first(x.friend).toLowerCase()) }));
  return out;
}
