/* TEXT THESE DRIVERS: THEIR ROUTE CHANGED (route-change-notice-1, owner Sun 2026-11-01).
 *
 * Sunday 11/1 was re-approved four times (v2 to v5) while five trucks were out. Every re-approval already raises a
 * DRIVER_ROUTE_CHANGED push for exactly the drivers whose stops, stop order or barn time changed (driver-notify.mjs,
 * by fingerprint). But three of the five had HSF alerts off, so those pushes sat PENDING "NO_PHONE" and nothing
 * anywhere told Bray. The only route the change had to Warrick Cleland's phone was Bray noticing and texting him by hand.
 *
 * THE RULE. On the business today and tomorrow, one TODAY card per day listing every driver whose phone does not yet
 * have the version of his route that changed what he drives, with the text already written:
 *
 *   "Hey Warrick, it's Bray. Your route changed: added Emily Dellingham. Open the app so it downloads."
 *
 * and one TEXT <NAME> per driver (the Operator's texting app; HSF sends nothing).
 *
 * WHO IS ON IT. A driver whose stops ACTUALLY changed since the version his phone has. Versions are day-wide (one
 * approval bumps every route on the day, v4 to v5 for all five drivers on 11/1 though only Warrick Cleland's changed), so
 * "his phone has an older version" alone is not a reason to text anybody. The test is the fingerprint driver-notify
 * stores with each notice: the notice his phone's version falls under, against what his route is now. Equal = his
 * phone already shows what he will drive, whatever the version number says.
 *
 * NOT ON IT. A phone that never fetched the route at all (that is the readiness and "has not got the route" story,
 * not a change). A route closed out, or with nothing left to deliver. A practice or fixture route. A past day.
 *
 * IT CLEARS BY ITSELF the moment his phone fetches (route_downloads) or reports (route_version_accepted) the version
 * that carries the change. Nothing is recorded when somebody taps TEXT.
 *
 * WHAT IT SAYS ABOUT THE PUSH, so "flagged" is visible: an alert went to his phone at H:MM, or his phone has HSF
 * alerts off and only a text reaches him, or it is held by quiet hours.
 *
 * NOTHING HERE SENDS ANYTHING, writes anything, or touches a route. Never throws: an unreadable day is no card. */

import { businessToday, businessMinutes } from './business-date.mjs';
import { routeStopList, routeFingerprint, barnByOfSchedule, clockOfMin, KINDS } from './driver-notify.mjs';
import { displayName } from './sender-identity.mjs';

export const CARD_TYPE = 'DRIVER_ROUTE_CHANGED_TEXT';

const q = (db, sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);

/* His first name; a fixture's "ZZ " prefix is not a name (the rule gear-check.mjs uses). */
export const firstOf = (name) => {
  const w = String(name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || '';
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
};
/* A customer's name as a driver reads it on his route: "DAVID TOLLINGHAM" and "michael sillingham" are written properly;
   a name with its own capitals (McBurney) is left as it is. */
export function customerWords(name) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) return 'a customer';
  if (n !== n.toUpperCase() && n !== n.toLowerCase()) return n;
  return n.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}
const listWords = (xs) => xs.length <= 1 ? (xs[0] || '') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
const parse = (json) => { try { const v = JSON.parse(json || 'null'); return Array.isArray(v) ? v : null; } catch { return null; } };
const stopKey = (s) => String(s.order_id) + '/' + Number(s.visit || 1);

/* WHAT CHANGED, in the words of the text: who was added, who was taken off, whether the order moved, the barn time.
   `before` null (a notice from before migration 0115) is "changed" with no detail: null. */
export function whatChanged(before, after, { names = new Map(), barnBefore = null, barnAfter = null } = {}) {
  if (!before) return null;
  const nameOf = (s) => customerWords(names.get(String(s.order_id))) + (Number(s.visit || 1) > 1 ? ' (trip ' + Number(s.visit) + ')' : '');
  const had = new Set(before.map(stopKey));
  const has = new Set(after.map(stopKey));
  const added = after.filter((s) => !had.has(stopKey(s)));
  const removed = before.filter((s) => !has.has(stopKey(s)));
  const parts = [];
  if (added.length) parts.push('added ' + listWords(added.map(nameOf)));
  if (removed.length) parts.push(listWords(removed.map(nameOf)) + (removed.length === 1 ? ' is' : ' are') + ' off your route');
  if (!added.length && !removed.length) {
    const kept = (list) => list.map((s) => stopKey(s) + '@' + Number(s.load_index || 1)).join(',');
    if (kept(before) !== kept(after)) parts.push('your stops are in a new order');
  }
  if (barnAfter !== null && barnAfter !== undefined && barnBefore !== barnAfter) {
    parts.push('be at the barn by ' + clockOfMin(Number(barnAfter)));
  }
  return parts.length ? parts.join('; ') : null;
}

/* The words Bray or Lyle sends. The sender is whoever is signed in (sender-identity.mjs: never a hard-coded name).
   A DRIVER text, not a customer text: the owner's 11/10 rule (every CUSTOMER text signs as Bray) does not apply, so this
   names the person actually signed in (displayName), the way it always has. */
export function changeText({ driverName, what, identity }) {
  const first = firstOf(driverName);
  const sender = (String(displayName(identity) || '').split(' ')[0]) || null;
  return (first ? 'Hey ' + first + ', ' : 'Hey, ') + (sender ? 'it’s ' + sender + '.' : 'it’s High School Firewood.') +
    ' Your route changed' + (what ? ': ' + what : '') + '. Open the app so it downloads.';
}

function pushWords(n, nowMs) {
  if (!n) return 'No alert was raised for his phone.';
  if (n.status === 'SENT') {
    const m = businessMinutes(Date.parse(n.sent_at || ''));
    return 'An alert went to his phone' + (m === null ? '' : ' at ' + clockOfMin(m)) + ', and it has not downloaded the change yet.';
  }
  if (n.status === 'HELD') return 'His alert is held by quiet hours.';
  if (/^NO_PHONE/.test(String(n.last_error || ''))) return 'His phone has HSF alerts off, so only a text reaches him.';
  if (n.status === 'OFF') return 'Route alerts are switched off in your rules, so only a text reaches him.';
  return 'His phone has not been sent an alert.';
}

/* EVERY DRIVER TO TEXT on `dates` (today and later only). One row per route:
   { route_id, route_date, driver_id, driver_name, driver_first, driver_phone, route_version, phone_version,
     what, text, pushed, push_words }. */
export async function routeChangeTexts(db, { dates = null, now = Date.now(), identity = null } = {}) {
  try {
    const nowMs = typeof now === 'string' ? Date.parse(now) : Number(now);
    const today = businessToday(nowMs);
    const days = [...new Set((dates || [today]).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && d >= today))];
    if (!days.length) return [];
    const routes = await q(db,
      `SELECT r.id AS route_id, r.route_date, r.driver_id, r.version, r.planned_schedule_json,
              d.display_name AS driver_name, d.phone AS driver_phone,
              (SELECT MAX(x.route_version) FROM route_downloads x WHERE x.route_id = r.id) AS downloaded_version
         FROM routes r JOIN drivers d ON d.id = r.driver_id
        WHERE r.route_date IN (${days.map(() => '?').join(',')}) AND r.status = 'APPROVED'
          AND r.practice_session_id IS NULL AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND d.active = 1
          AND NOT EXISTS (SELECT 1 FROM route_day_close c WHERE c.route_id = r.id)
          AND EXISTS (SELECT 1 FROM route_stops s WHERE s.route_id = r.id AND UPPER(s.status) NOT IN ('CANCELED', 'COMPLETE'))
        ORDER BY r.route_date, d.display_name`, ...days);
    if (!routes.length) return [];
    const out = [];
    for (const r of routes) {
      /* What his phone has: the newest version it fetched or said it holds (an acceptance is the app's own word). */
      const acc = await db.prepare(`SELECT MAX(route_version) AS v FROM route_version_accepted WHERE route_id = ?`)
        .bind(r.route_id).first().catch(() => null);
      const vs = [r.downloaded_version, acc && acc.v].filter((v) => v !== null && v !== undefined).map(Number);
      if (!vs.length) continue;
      const phoneV = Math.max(...vs);
      if (phoneV >= Number(r.version)) continue;
      const notices = await q(db,
        `SELECT * FROM driver_notifications WHERE driver_id = ? AND route_id = ? AND kind IN (?, ?)
          ORDER BY route_version DESC, created_at DESC, rowid DESC`, r.driver_id, r.route_id, KINDS.ROUTE_READY, KINDS.ROUTE_CHANGED);
      const live = await routeStopList(db, r.route_id);
      const fpNow = await routeFingerprint(db, r.route_id, r.planned_schedule_json, live);
      const baseline = notices.find((n) => Number(n.route_version) <= phoneV) || null;
      const changed = baseline ? baseline.fingerprint !== fpNow : notices.some((n) => Number(n.route_version) > phoneV);
      if (!changed) continue;
      const before = baseline ? parse(baseline.stops_json) : null;
      const ids = [...new Set([...(before || []), ...live].map((s) => String(s.order_id)))];
      const names = new Map((ids.length ? await q(db,
        `SELECT id, customer_name FROM orders WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids) : [])
        .map((o) => [String(o.id), o.customer_name]));
      const what = whatChanged(before, live, { names, barnBefore: baseline ? baseline.barn_by_min : null,
        barnAfter: barnByOfSchedule(r.planned_schedule_json) });
      const newest = notices[0] || null;
      out.push({ route_id: r.route_id, route_date: r.route_date, driver_id: r.driver_id, driver_name: r.driver_name,
        driver_first: firstOf(r.driver_name) || 'The driver', driver_phone: r.driver_phone || null,
        route_version: Number(r.version), phone_version: phoneV, what,
        text: changeText({ driverName: r.driver_name, what, identity }),
        pushed: !!(newest && newest.status === 'SENT'), push_words: pushWords(newest, nowMs) });
    }
    return out;
  } catch { return []; }
}

/* THE CARD'S OWN WORDS, one card per day. */
export function changeCardWords(rows) {
  const n = rows.length;
  const title = n === 1
    ? 'Text ' + (rows[0].driver_first || 'him') + ': his route changed and his phone does not have it yet'
    : 'Text these ' + n + ' drivers: their routes changed and their phones do not have it yet';
  const detail = rows.map((r) => r.driver_name + ' (' + (r.what ? r.what : 'route changed') + '). ' + r.push_words).join(' ');
  return { title, detail };
}
