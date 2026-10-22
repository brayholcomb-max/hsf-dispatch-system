/* THE ROUGH PLAN FOR THE CREW (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 * Every week or so the owner sends the team one group text with the rough plan for the next week or so, and Claude was
 * writing it for him from the app. This writes it from what HSF has RECORDED, never from a guess:
 *
 *   - a day's crew is every driver on a route for it (approved or still a draft) and every driver whose recorded answer
 *     for it is YES. Nobody else, however likely. A first-routes driver rides with Lyle ("riding with the operator").
 *   - a day with no approved route yet says "(planned)", because it is.
 *   - days that have deliveries booked and nobody recorded go into one line that asks everyone when they are free
 *     ("Next weekend (Oct 31 and Nov 1): we'll have deliveries, mostly Saturday. Everyone, let me know ...").
 *   - a driver who is out (inactive, or who said NO to every weekend day in the next three weeks: Colby is injured until
 *     January and his answers say so) is never listed and is not a recipient.
 *
 * The window runs from tomorrow through the Sunday after next week's start (7 to 10 days). HSF sends nothing: the owner
 * copies the words and the recipient list (full names: there are three Warricks). No em dash anywhere. */
import { businessToday, addDays, dayOfWeek } from './business-date.mjs';
import { firstRouteDriverIds } from './first-routes.mjs';

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const CREW_OPENING = 'Hey guys, here\'s the rough plan for the next week or so. All of this is subject to change, so if anything doesn\'t work for you or you need something, let me know now.';
export const CREW_ASK_END = 'Everyone, let me know which days and times you\'re free.';
export const CREW_CLOSING = 'Exact times and stops will be in the app the night before. Thanks guys!';
export const RIDING_WITH_LYLE = 'riding with the operator';
const OUT_HORIZON_DAYS = 21;

export const monthDay = (date) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(date || '')); return m ? MONTH[Number(m[1]) - 1] + ' ' + Number(m[2]) : String(date || ''); };
const weekdayName = (date) => { const i = dayOfWeek(date); return i === null ? String(date) : WEEKDAY[i]; };
const noDash = (s) => String(s || '').replace(/[—–]/g, '-');
/* "A", "A and B", "A, B, and C" (the owner's own list, with the comma before "and" for three or more). */
export function crewList(names) {
  if (names.length <= 1) return names.join('');
  if (names.length === 2) return names[0] + ' and ' + names[1];
  return names.slice(0, -1).join(', ') + ', and ' + names[names.length - 1];
}

/* The window: tomorrow through the Sunday on or after tomorrow + 6. */
export function crewWindow(today) {
  const start = addDays(today, 1);
  let end = addDays(start, 6);
  while (dayOfWeek(end) !== 0) end = addDays(end, 1);
  const dates = [];
  for (let d = start; d <= end; d = addDays(d, 1)) dates.push(d);
  return { start, end, dates };
}

/* PURE: the words, from what was read. `days`: [{ date, crew: [{ name, riding }], approved, deliveries }]. */
export function crewWeekWords({ today, days }) {
  const { dates } = crewWindow(today);
  const firstWeekEnd = addDays(today, 7);                       // a weekday name alone is unambiguous up to here
  const label = (date) => (date <= firstWeekEnd ? weekdayName(date) : weekdayName(date) + ', ' + monthDay(date));
  const lines = [];
  const ask = [];
  for (const date of dates) {
    const d = days.find((x) => x.date === date);
    if (!d) continue;
    if (d.crew.length) {
      const names = d.crew.map((c) => noDash(c.name) + (c.riding ? ' (' + c.riding + ')' : ''));
      lines.push(label(date) + (d.approved ? '' : ' (planned)') + ': ' + crewList(names));
    } else if (d.deliveries > 0) ask.push(d);
  }
  if (ask.length) {
    /* One line for every day that has deliveries and nobody recorded. Both days of one weekend read "Next weekend
       (Oct 31 and Nov 1)"; anything else is named day by day. */
    const satOf = (d) => (dayOfWeek(d) === 0 ? addDays(d, -1) : d);
    const bothOfOneWeekend = ask.length === 2 && dayOfWeek(ask[0].date) === 6 && ask[1].date === addDays(ask[0].date, 1);
    let thisSat = today;
    if (dayOfWeek(today) === 0) thisSat = addDays(today, -1);
    else while (dayOfWeek(thisSat) !== 6) thisSat = addDays(thisSat, 1);
    let head;
    if (bothOfOneWeekend) {
      const sat = satOf(ask[0].date);
      const which = sat === thisSat ? 'This weekend' : sat === addDays(thisSat, 7) ? 'Next weekend' : 'The weekend of ' + monthDay(sat);
      head = which + ' (' + monthDay(sat) + ' and ' + monthDay(addDays(sat, 1)) + ')';
    } else head = crewList(ask.map((d) => label(d.date) + (d.date <= firstWeekEnd ? ' (' + monthDay(d.date) + ')' : '')));
    const total = ask.reduce((n, d) => n + d.deliveries, 0);
    const top = ask.slice().sort((a, b) => b.deliveries - a.deliveries)[0];
    const mostly = ask.length > 1 && top.deliveries / total >= 0.6 ? ', mostly ' + weekdayName(top.date) : '';
    lines.push(head + ': we\'ll have deliveries' + mostly + '. ' + CREW_ASK_END);
  }
  if (!lines.length) return null;
  return [CREW_OPENING, ...lines, CREW_CLOSING].join('\n\n');
}

/* The whole thing, read from the database. */
export async function crewWeek(db, { today = businessToday() } = {}) {
  const { start, end, dates } = crewWindow(today);
  const { results: drivers = [] } = await db.prepare(
    `SELECT id, display_name, active FROM drivers WHERE COALESCE(practice_session_id, '') = ''`).all().catch(() => ({ results: [] }));
  const nameOf = new Map(drivers.map((d) => [d.id, String(d.display_name || '').trim()]));
  const active = new Set(drivers.filter((d) => Number(d.active) === 1).map((d) => d.id));

  const { results: routes = [] } = await db.prepare(
    `SELECT r.route_date, r.driver_id, r.status FROM routes r
      WHERE r.route_date BETWEEN ? AND ? AND r.status IN ('APPROVED', 'DRAFT') AND r.driver_id IS NOT NULL
        AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION' AND r.practice_session_id IS NULL`).bind(start, end).all().catch(() => ({ results: [] }));
  const horizonEnd = addDays(today, OUT_HORIZON_DAYS);
  const { results: answers = [] } = await db.prepare(
    `SELECT driver_id, delivery_date, response FROM driver_availability WHERE delivery_date BETWEEN ? AND ?`).bind(start, horizonEnd > end ? horizonEnd : end).all().catch(() => ({ results: [] }));
  const { results: booked = [] } = await db.prepare(
    `SELECT COALESCE(o.planned_date, o.requested_date) AS day, COUNT(*) AS n FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) BETWEEN ? AND ?
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND UPPER(COALESCE(o.order_status, '')) NOT IN ('CANCELED', 'CANCELLED', 'VOID', 'COMPLETED')
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
      GROUP BY day`).bind(start, end).all().catch(() => ({ results: [] }));
  const deliveriesOn = new Map(booked.map((b) => [b.day, Number(b.n) || 0]));

  /* OUT: inactive, or NO on every weekend day from tomorrow through three weeks out, with no YES and no route anywhere. */
  const weekendDays = [];
  for (let d = start; d <= horizonEnd; d = addDays(d, 1)) { const i = dayOfWeek(d); if (i === 0 || i === 6) weekendDays.push(d); }
  const out = new Map();
  for (const id of nameOf.keys()) {
    if (!active.has(id)) { out.set(id, 'not active'); continue; }
    const mine = answers.filter((a) => a.driver_id === id);
    const no = new Set(mine.filter((a) => String(a.response).toUpperCase() === 'NO').map((a) => a.delivery_date));
    const yes = mine.some((a) => String(a.response).toUpperCase() === 'YES') || routes.some((r) => r.driver_id === id);
    if (!yes && weekendDays.length && weekendDays.every((d) => no.has(d))) out.set(id, 'said no to every weekend through ' + monthDay(horizonEnd));
  }

  const days = [];
  const listed = [];
  for (const date of dates) {
    const onRoute = routes.filter((r) => r.route_date === date && !out.has(r.driver_id));
    const yes = answers.filter((a) => a.delivery_date === date && String(a.response).toUpperCase() === 'YES' && !out.has(a.driver_id));
    const ids = [...new Set(onRoute.map((r) => r.driver_id).concat(yes.map((a) => a.driver_id)))].filter((id) => nameOf.has(id));
    const firsts = ids.length ? await firstRouteDriverIds(db, ids, date) : new Set();
    /* Drivers on a route first (approved before draft), then the YES answers, each group by name. */
    const rank = (id) => { const r = onRoute.find((x) => x.driver_id === id); return r ? (r.status === 'APPROVED' ? 0 : 1) : 2; };
    ids.sort((a, b) => rank(a) - rank(b) || (firsts.has(a) ? 1 : 0) - (firsts.has(b) ? 1 : 0) || nameOf.get(a).localeCompare(nameOf.get(b)));
    const crew = ids.map((id) => ({ driver_id: id, name: nameOf.get(id), riding: firsts.has(id) ? RIDING_WITH_LYLE : null, on_route: rank(id) < 2 }));
    for (const c of crew) if (!listed.includes(c.driver_id)) listed.push(c.driver_id);
    days.push({ date, weekday: weekdayName(date), crew, approved: onRoute.some((r) => r.status === 'APPROVED'), deliveries: deliveriesOn.get(date) || 0 });
  }
  const text = crewWeekWords({ today, days });
  const asksEveryone = !!text && text.indexOf(CREW_ASK_END) !== -1;
  const recipientIds = listed.slice();
  if (asksEveryone) {
    for (const id of [...active].sort((a, b) => nameOf.get(a).localeCompare(nameOf.get(b)))) if (!out.has(id) && !recipientIds.includes(id)) recipientIds.push(id);
  }
  return {
    today, from: start, to: end, text,
    recipients: recipientIds.map((id) => nameOf.get(id)),
    days: days.filter((d) => d.crew.length || d.deliveries),
    left_out: [...out.entries()].filter(([id]) => active.has(id)).map(([id, why]) => ({ name: nameOf.get(id), why }))
  };
}
