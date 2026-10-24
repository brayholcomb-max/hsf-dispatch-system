/* HAS HE CONFIRMED HIS WHEELBARROW, STRAP AND BLOWER OR BROOM FOR TOMORROW? (release-c gear, owner 2026-10-17;
 * the blower or broom joined the wheelbarrow and the strap on 2026-10-24: "Those are all three very important.")
 *
 * Saturday 10/17: Bowman arrived at the barn with no wheelbarrow. He never opened the app the night before,
 * so nothing anywhere said so until he was standing there with a truck to load.
 *
 * THE RULE. From 7:00 PM Eastern the evening before, every driver on an APPROVED production route for the
 * next day whose phone has not confirmed his gear for that date is one card on Lyle's AND Bray's TODAY and
 * one alert to both of them:
 *
 *   "<first name> hasn’t confirmed his wheelbarrow, strap and blower or broom for tomorrow, text him"
 *
 * with one action (TEXT him: the words are prepared, Lyle or Bray sends them from Google Voice). Once raised
 * the evening before (its operator_events row, GEAR:<route>), it stays until it is no longer true, through the
 * route's own morning ("... for today"); a route first seen on its own morning was never part of the
 * night-before check and is left to the barn's "in my truck right now". It clears by itself when:
 *   - his phone's readiness receipt for that date carries the gear (the receipt the Driver sends from READY
 *     FOR TOMORROW and on every check: no GEAR_NOT_CONFIRMED in reason_codes, driver-shared.mjs), or
 *   - on the route's own day, he has said "Wheelbarrow is in my truck right now", "Strap is in my truck
 *     right now" and "Blower or broom is in my truck right now" at the barn (readiness.mjs, today only), or
 *   - he has left the barn, delivered a stop, or his day is closed (there is nothing left to text about).
 *
 * WHAT COUNTS AS CONFIRMED. Any receipt for that date without GEAR_NOT_CONFIRMED, from any of his phones: he
 * said it once, and an old second tab reporting later does not take it back. A receipt for another date
 * is not about this one. No receipt at all is "has not opened HSF for tomorrow", the case that cost the 17th.
 *
 * WHO IS ASKED ABOUT. Exactly the drivers on that day's APPROVED, PRODUCTION, non-practice routes who are
 * active. A driver who is not on such a route never raises anything, however many boxes he has not ticked.
 *
 * DEDUPED per driver per day: one state per route (operator-events.mjs GEAR:<route>), one push per route ever
 * (notification_sends), one TODAY card per route (card key gear:<route>).
 *
 * NOTHING HERE SENDS ANYTHING. No driver and no customer is ever messaged by HSF. */

import { businessToday, businessMinutes, addDays } from './business-date.mjs';
import { isStaleToday } from './readiness.mjs';

export const CARD_TYPE = 'DRIVER_GEAR_NOT_CONFIRMED';
/* The three the driver brings, as the server's departure items: all three said at the barn is an answer. */
export const GEAR_KEYS = ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM'];
/* 7:00 PM Eastern, as minutes after midnight on the business clock. */
export const GEAR_CHECK_MINUTE = 19 * 60;

/* His first name; a fixture's "ZZ " prefix is not a name (the same rule as notify-target.mjs). */
const firstOf = (name) => {
  const w = String(name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || '';
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : 'The driver';
};

/* The route days asked about at `now`: tomorrow's from 7 PM, and today's (only what last evening raised). */
export function gearCheckDays(now = Date.now()) {
  const today = businessToday(now);
  const min = businessMinutes(now);
  return min !== null && min >= GEAR_CHECK_MINUTE ? [today, addDays(today, 1)] : [today];
}

/* The words: the card's title, why it matters, and the text Lyle or Bray sends him (never sent by HSF). */
export function gearWords({ driverName, isToday, opened }) {
  const first = firstOf(driverName);
  const when = isToday ? 'today' : 'tomorrow';
  return {
    first,
    headline: first + ' hasn’t confirmed his wheelbarrow, strap and blower or broom for ' + when + ', text him',
    detail: (opened ? 'He opened HSF but has not ticked his own wheelbarrow, tie-down strap and blower or broom for ' + when + '.'
      : 'His phone has not opened HSF for ' + when + ', so nothing says he has them.') +
      ' No wheelbarrow, strap or blower/broom = he can’t drive.',
    text: 'Hi ' + first + ', HSF doesn’t show your wheelbarrow, strap and blower or broom for ' + when + '. Open the HSF app and tick them ' +
      (isToday ? 'now' : 'tonight') + '. No wheelbarrow, strap or blower/broom = you can’t drive.'
  };
}

/* EVERY DRIVER WHO SHOULD BE TEXTED, at `now`. One row per route:
   { route_id, route_date, driver_id, driver_name, driver_first, driver_phone, is_today, opened,
     headline, detail, text }. Never throws: an unreadable answer is no card, never a guessed one. */
export async function gearNotConfirmed(db, { now = Date.now() } = {}) {
  const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
  const today = businessToday(nowMs);
  const days = gearCheckDays(nowMs);
  const marks = days.map(() => '?').join(',');
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);
  const routes = await q(
    `SELECT r.id AS route_id, r.route_date, r.driver_id, d.display_name AS driver_name, d.phone AS driver_phone,
            EXISTS (SELECT 1 FROM route_departures dep WHERE dep.route_id = r.id AND dep.departed_at IS NOT NULL) AS departed,
            EXISTS (SELECT 1 FROM route_day_close c WHERE c.route_id = r.id) AS closed,
            EXISTS (SELECT 1 FROM route_stops s WHERE s.route_id = r.id AND UPPER(s.status) = 'COMPLETE') AS worked,
            EXISTS (SELECT 1 FROM device_readiness x WHERE x.driver_id = r.driver_id AND x.for_date = r.route_date) AS opened,
            EXISTS (SELECT 1 FROM device_readiness x WHERE x.driver_id = r.driver_id AND x.for_date = r.route_date
                      AND COALESCE(x.reason_codes, '[]') NOT LIKE '%GEAR_NOT_CONFIRMED%') AS confirmed,
            EXISTS (SELECT 1 FROM operator_events e WHERE e.state_key = 'GEAR:' || r.id) AS raised
       FROM routes r JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date IN (${marks}) AND r.status = 'APPROVED' AND r.practice_session_id IS NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND d.active = 1
      ORDER BY r.route_date, d.display_name`, ...days);
  const open = routes.filter((r) => !Number(r.departed) && !Number(r.closed) && !Number(r.worked) && !Number(r.confirmed) &&
    (r.route_date !== today || !!Number(r.raised)));
  if (!open.length) return [];
  /* On the route's own day, "in my truck right now" at the barn is an answer too (said today only). */
  const todays = open.filter((r) => r.route_date === today);
  const barn = new Map();
  if (todays.length) {
    const ids = todays.map((r) => r.driver_id);
    const rows = await q(
      `SELECT driver_id, item_key, state, confirmed_at FROM driver_readiness
        WHERE delivery_date = ? AND item_key IN (${GEAR_KEYS.map(() => '?').join(',')}) AND data_mode = 'PRODUCTION'
          AND driver_id IN (${ids.map(() => '?').join(',')})`, today, ...GEAR_KEYS, ...ids);
    for (const g of rows) {
      if (g.state !== 'CONFIRMED' || isStaleToday(g.item_key, g.state, g.confirmed_at, nowMs)) continue;
      if (!barn.has(g.driver_id)) barn.set(g.driver_id, new Set());
      barn.get(g.driver_id).add(g.item_key);
    }
  }
  const out = [];
  for (const r of open) {
    const isToday = r.route_date === today;
    if (isToday && GEAR_KEYS.every((k) => (barn.get(r.driver_id) || new Set()).has(k))) continue;
    const w = gearWords({ driverName: r.driver_name, isToday, opened: !!Number(r.opened) });
    out.push({ route_id: r.route_id, route_date: r.route_date, driver_id: r.driver_id, driver_name: r.driver_name,
      driver_first: w.first, driver_phone: r.driver_phone || null, is_today: isToday, opened: !!Number(r.opened),
      headline: w.headline, detail: w.detail, text: w.text });
  }
  return out;
}
