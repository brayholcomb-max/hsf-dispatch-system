/* REFERRALS GO TO THE REFERRER (owner, 10/8).

   "The guys that get referred get those orders when the days are getting mapped."

   An order's preferred_driver_id (the order sheet's "Referred by / goes with (driver)") used to be only a
   preference the assignment board listed. The owner's rule makes it a plan input: when a delivery day is
   planned, an order that names a driver goes WITH that driver — by the same "who delivers it" pin the
   Operator would set himself (route-pins.js, action ASSIGN), so every planner already honours it.

   WHAT THIS DOES, AND WHAT IT REFUSES TO DO

     * The named driver has said YES for the day (he is in the plan's drivers): the pin is created, checked
       first by planning the day with it. Source 'REFERRAL' (created_by), reason 'Referred by <Driver>'.
     * He is not driving that day: nothing is pinned. One note, so the owner can decide.
     * The pin would break the day (the pin path's own refusal: a promise, a truck load, a driver's hours):
       nothing is pinned, and the note says why.
     * The owner's word always wins, and only an EXPLICIT word counts. An order the owner has pinned to
       another driver himself is left alone. Taking the referral pin off (UNPIN, RESET) is not that: it is
       made again at the next look, because referrals ALWAYS go to the kids that get them. The way out is
       an override: "deliver without <Driver> this time", with a reason, recorded per order per day.
     * NEVER SILENTLY WITH SOMEONE ELSE (owner, 10/8). When the referrer is not driving the day, or putting
       the delivery with him would break the day, the note BLOCKS APPROVE & SEND for that day until the
       referrer is driving (the pin then applies) or the owner records the override. The approval
       preflight enforces the same rule from the assignments themselves (referralBlockers), so a plan
       that puts a referred order with anyone else cannot be sent by any route.
     * Exactly once. A second look at the same day finds the pin and does nothing (the table also holds
       one live pin per order per day, and the insert ignores a conflict).
     * A day that has already been sent is not touched: its routes are the drivers' phones.

   Nothing here may fail a plan. Any error reads as "no referrals applied". */

import { newId, nowIso, audit } from './db.mjs';
import { planWithPins, PIN_DRIVER } from './route-pins.mjs';
import { committedPlan } from './committed-plan.mjs';

export const REFERRAL_SOURCE = 'REFERRAL';

const overrideKey = (date) => 'referral_override:' + date;

/* The owner's explicit "deliver without <Driver> this time", per day: { [order_id]: { reason, by, at, driver_id } }.
   Kept in operator_settings (no table of its own). A read that fails is "no overrides": the order stays blocked. */
export async function loadReferralOverrides(db, date) {
  try {
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(overrideKey(date)).first();
    const v = row && row.value_json ? JSON.parse(row.value_json) : null;
    return (v && v.orders) || {};
  } catch { return {}; }
}

export async function saveReferralOverrides(db, date, orders, who) {
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`
  ).bind(overrideKey(date), JSON.stringify({ orders }), nowIso(), who || 'operator').run();
}

/* Has the owner explicitly put this order with somebody other than the referrer? His override, or his own
   pin that names another driver. A referral pin (source REFERRAL) is never the owner's word. */
const ownerChoseOther = (orderId, referrerId, overrides, pins) =>
  !!overrides[orderId] ||
  (pins || []).some((p) => String(p.order_id) === String(orderId) && p.created_by !== REFERRAL_SOURCE &&
    p.target_driver_id && String(p.target_driver_id) !== String(referrerId));

const dayWords = (date) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(date || ''));
  return m ? Number(m[1]) + '/' + Number(m[2]) : String(date || '');
};

/* inputs: loadInputs(); pins: the live pins for the day; build/recommend: the same solve the plan uses.
   Returns { pins: live pins including any just made, notes: [...] }. */
export async function applyReferralPins(db, date, { inputs, pins, build, recommend }) {
  const notes = [];
  let live = pins || [];
  try {
    const orders = (inputs && inputs.orders) || [];
    /* An order the Operator split across drivers (split-order-1) already names who carries each part. */
    const referred = orders.filter((o) => o && o.preferred_driver_id && !o.split);
    if (!referred.length) return { pins: live, notes };

    const overrides = await loadReferralOverrides(db, date);
    const driving = new Map(((inputs && inputs.planDrivers) || []).map((d) => [String(d.id), d]));
    const nameOf = async (id) => {
      const d = ((inputs && inputs.drivers) || []).find((x) => String(x.id) === String(id));
      if (d && d.display_name) return d.display_name;
      const row = await db.prepare('SELECT display_name FROM drivers WHERE id = ?').bind(id).first().catch(() => null);
      return (row && row.display_name) || 'that driver';
    };
    const noteFor = (o, who, kind, says, extra = {}) => ({ order_id: o.id, customer_name: o.customer_name || null,
      driver_id: o.preferred_driver_id, driver_name: who, kind, says, blocks: kind !== 'OVERRIDDEN', ...extra });

    const candidates = [];
    for (const o of referred) {
      const who = await nameOf(o.preferred_driver_id);
      const ov = overrides[o.id];
      if (ov) {
        notes.push(noteFor(o, who, 'OVERRIDDEN', (o.customer_name || 'A customer') + ' was referred by ' + who +
          '; delivering without ' + who + ' this time' + (ov.reason ? ' (' + ov.reason + ')' : '') + '.', { reason: ov.reason || null }));
        continue;
      }
      if (ownerChoseOther(o.id, o.preferred_driver_id, overrides, live)) continue;
      const here = live.find((p) => String(p.order_id) === String(o.id));
      const isDriving = driving.has(String(o.preferred_driver_id));
      if (!isDriving) {
        notes.push(noteFor(o, who, 'DRIVER_NOT_DRIVING',
          (o.customer_name || 'A customer') + ' was referred by ' + who + ', who is not driving ' + dayWords(date) + '.'));
      } else if (!here) {
        candidates.push({ order: o, who });
      }
    }
    if (!candidates.length) return { pins: live, notes };

    /* A sent day belongs to the drivers' phones. */
    if (await committedPlan(db, date).catch(() => null)) return { pins: live, notes };

    const asPin = (c) => ({ order_id: c.order.id, kind: PIN_DRIVER, reason: 'Referred by ' + c.who,
      target_driver_id: c.order.preferred_driver_id, created_by: REFERRAL_SOURCE });
    const suggested = recommend(build({}));
    /* The pin path's own check: plan the day with the pin, refuse what breaks it. */
    const verdict = (list) => {
      const result = planWithPins({ build, recommend, pins: live.concat(list.map(asPin)), suggested });
      const ids = new Set(list.map((c) => String(c.order.id)));
      const conflict = (result.conflicts || []).find((c) => ids.has(String(c.order_id)));
      if (conflict) return { ok: false, why: conflict.why };
      if (result.refused) return { ok: false, why: result.refused.says };
      return { ok: true };
    };
    let accepted = [];
    const refused = [];
    if (verdict(candidates).ok) accepted = candidates;
    else {
      /* One at a time, so a referral that breaks the day does not hold back one that does not. */
      for (const c of candidates) {
        const v = verdict(accepted.concat([c]));
        if (v.ok) accepted.push(c); else refused.push({ c, why: v.why });
      }
    }
    for (const { c, why } of refused) {
      notes.push(noteFor(c.order, c.who, 'WOULD_BREAK_DAY',
        (c.order.customer_name || 'A customer') + ' was referred by ' + c.who + ', but putting the delivery with him ' +
        'would break the day: ' + String(why || 'it does not fit').replace(/\.$/, '') + '.'));
    }

    const ts = nowIso();
    for (const c of accepted) {
      const p = asPin(c);
      const r = await db.prepare(
        `INSERT OR IGNORE INTO route_order_pins
           (id, delivery_date, order_id, kind, reason, target_driver_id, seq_rank, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
        .bind(newId('pin'), date, p.order_id, p.kind, p.reason, p.target_driver_id, REFERRAL_SOURCE, ts).run();
      if (r && r.meta && r.meta.changes) {
        await audit(db, { actorType: 'SYSTEM', actorId: REFERRAL_SOURCE, action: 'ROUTE_PIN_REFERRAL',
          entityType: 'order', entityId: p.order_id,
          after: { date, driver_id: p.target_driver_id, reason: p.reason } }).catch(() => {});
      }
      live = live.concat([{ ...p, id: null, created_at: ts, seq_rank: null }]);
    }
    /* Read back, so the plan carries the rows exactly as stored (and a concurrent look that made the
       same pin first is counted once). */
    if (accepted.length) {
      const { results = [] } = await db.prepare(
        `SELECT id, order_id, kind, reason, target_driver_id, seq_rank, created_by, created_at
           FROM route_order_pins WHERE delivery_date = ? AND removed_at IS NULL ORDER BY created_at, id`
      ).bind(date).all();
      const on = new Set(orders.map((o) => String(o.id)));
      live = results.filter((r) => on.has(String(r.order_id)));
    }
  } catch { /* a referral can never fail a plan */ }
  return { pins: live, notes };
}

/* THE REFERRAL, AS A PIN THE REPAIRS CAN READ (route-change-notice-1, production Sun 2026-11-01).
 *
 * applyReferralPins above makes the referral a stored pin when a day is planned, and deliberately does nothing on a
 * day that has been SENT ("its routes are the drivers' phones"). So a referred order that arrived after the day was
 * sent reached the repairs (rolling-dispatch.mjs, repair-plan.mjs) as an ordinary order: ROLLING put Emily Dellingham's
 * CUSTOM order (preferred_driver_id = Ansel) on Warrick Cleland, pins_not_kept was empty, and APPROVE_ALL then refused the
 * repair with REFERRER_NOT_WITH_ORDER. The repair and the approval preflight disagreed about the same rule.
 *
 * The answer is the same rule in both places, without a write on a GET: every referred order the owner has NOT
 * explicitly put elsewhere (an override, or his own pin) and that has no live pin of its own is handed to the repair as
 * a "who delivers it" pin to the referrer, in memory only, created_by REFERRAL. The repair then keeps it like any pin
 * (the referrer's route), or names it in pins_not_kept with the reason it could not (he is not driving, or it would
 * break his day), which is exactly the case referralBlockers refuses to send. Never throws: no pins on any error. */
export async function referralRepairPins(db, date, orders, livePins = []) {
  try {
    const referred = (orders || []).filter((o) => o && o.preferred_driver_id);
    if (!referred.length) return [];
    const overrides = await loadReferralOverrides(db, date);
    const pinned = new Set((livePins || []).map((p) => String(p.order_id)));
    const out = [];
    for (const o of referred) {
      if (pinned.has(String(o.id))) continue;
      if (ownerChoseOther(o.id, o.preferred_driver_id, overrides, livePins)) continue;
      const row = await db.prepare('SELECT display_name FROM drivers WHERE id = ?').bind(o.preferred_driver_id).first()
        .catch(() => null);
      out.push({ id: null, order_id: o.id, kind: PIN_DRIVER, reason: 'Referred by ' + ((row && row.display_name) || 'a driver'),
        target_driver_id: o.preferred_driver_id, seq_rank: null, created_by: REFERRAL_SOURCE, created_at: null });
    }
    return out;
  } catch { return []; }
}

/* THE APPROVAL'S OWN CHECK (owner, 10/8: never silently plan the order with someone else).

   Whatever route a plan took — a pin that was refused, the referrer withdrawing, a hand edit — an
   assignment that puts a referred order with anybody but the referrer stops the day from being sent,
   unless the owner has said so explicitly (an override, or his own pin to the other driver).
   `assignments` is the plan being approved; `orders` are rows with preferred_driver_id. */
export async function referralBlockers(db, date, { assignments, orders }) {
  const problems = [];
  try {
    const referred = new Map((orders || []).filter((o) => o && o.preferred_driver_id).map((o) => [String(o.id), o]));
    if (!referred.size) return problems;
    const mismatched = [];
    for (const a of (assignments || [])) {
      for (const st of (a.stops || [])) {
        const o = referred.get(String(st.order_id));
        if (o && String(a.driver_id) !== String(o.preferred_driver_id)) mismatched.push({ o, driver_id: a.driver_id });
      }
    }
    if (!mismatched.length) return problems;
    const overrides = await loadReferralOverrides(db, date);
    const { results: pins = [] } = await db.prepare(
      `SELECT order_id, kind, target_driver_id, created_by FROM route_order_pins
        WHERE delivery_date = ? AND removed_at IS NULL`).bind(date).all().catch(() => ({ results: [] }));
    for (const m of mismatched) {
      if (ownerChoseOther(m.o.id, m.o.preferred_driver_id, overrides, pins)) continue;
      const row = await db.prepare('SELECT display_name FROM drivers WHERE id = ?').bind(m.o.preferred_driver_id).first().catch(() => null);
      const who = (row && row.display_name) || 'the driver who referred them';
      problems.push({ kind: 'REFERRER_NOT_WITH_ORDER', order_id: m.o.id, customer_name: m.o.customer_name,
        driver_id: m.o.preferred_driver_id, driver_name: (row && row.display_name) || null,
        what: (m.o.customer_name || 'A customer') + ' was referred by ' + who + ', and this plan does not put the delivery ' +
          'with ' + who + '. Get ' + who + ' driving ' + dayWords(date) + ', or choose to deliver without ' + who + ' this time.' });
    }
  } catch { /* the check must never be what takes an approval down */ }
  return problems;
}
