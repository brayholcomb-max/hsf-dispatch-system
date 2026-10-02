/* THE DAY PACKET: DRIVER TEXTS, LYLE'S DAY, THE TIMELINE (day-packet-1, 2026-10-02).
 *
 * WHAT IT REPLACES. After a day is sent, Bray assembled every driver's text and Lyle's plan by hand:
 * the route board for who drives and in what order, the plan for barn and reload times, the phone
 * list for who still has to open the app, the driver sheet for whose hours were agreed, the truck
 * list, and the SOP for the gear line. Then a text per driver, typed or pasted. Every one of those
 * texts silently went out of date the moment the day changed.
 *
 * WHAT IT IS. Drafts, built from the truth HSF already keeps, never sent by HSF:
 *   committedPlan()        the day AS SENT: who drives, which load, the approved barn / reload /
 *                          return clock, count or no count, and whether the stop order was ever
 *                          checked against a map (committed-plan.mjs);
 *   repairSignals()        whether the world moved after the day was sent: a new or cancelled order,
 *                          a driver's hours, a truck, a customer's window (committed-plan.mjs);
 *   phoneReadinessForDay() each driver's phone, one verdict and one action (phone-readiness.mjs);
 *   driver_availability    whether the driver agreed the hours the route uses;
 *   driver_readiness       on the day itself, whether the strap and wheelbarrow were confirmed.
 * Nothing here is a second readiness model, a second plan or a second clock.
 *
 * NEVER INVENTED. A time the plan does not hold is a missing fact, said as missing. A barn time
 * that is missing blocks that driver's draft (a text with a hole in it is worse than no text);
 * a return time that is missing is left out and named. Times from a plan whose stop order was not
 * road-checked are said with "about".
 *
 * NEVER STALE WITHOUT SAYING SO. `basis` is every material input, and `fingerprint` its hash. A
 * packet shown later is compared against the current fingerprint; any difference is STALE. And
 * while the day has changed since it was sent (repairSignals), nothing can be copied at all: the
 * texts would describe routes the drivers will not drive. The new routes have to be reviewed and
 * sent first, then the packet regenerated, by a person.
 *
 * Read-only. It writes nothing, sends nothing, and holds no customer detail in a driver text. */
import { committedPlan, repairSignals } from './committed-plan.mjs';
import { phoneReadinessForDay, currentDriverGeneration } from './phone-readiness.mjs';
import { trucksByDriver, planningCapacityOf } from './trucks.mjs';
import { businessToday } from './business-date.mjs';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayWords(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return String(date || '');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return DAYS[d.getUTCDay()] + ' ' + MONTHS[d.getUTCMonth()] + ' ' + Number(m[3]);
}
export function weekday(date) { return dayWords(date).split(' ')[0]; }

/* 527 -> "8:47 AM". */
export function clockOf(min) {
  const m = Math.round(Number(min)), h = Math.floor(m / 60) % 24;
  return ((h % 12) || 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + (h >= 12 ? 'PM' : 'AM');
}
/* "8:47 AM" -> 527, else null. */
export function clockMin(t) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim());
  return m ? (Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null;
}

/* A driver is addressed by first name. Fixture names carry a leading "ZZ"; it is not a name. */
export function firstName(display) {
  const parts = String(display || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && /^zz$/i.test(parts[0])) parts.shift();
  return parts[0] || 'there';
}

/* Texts never carry an em or en dash (owner rule). Applied to every draft as it is built. */
export function plainText(s) {
  return String(s).replace(/\s*[—–]\s*/g, ', ').replace(/ {2,}/g, ' ').replace(/,\s*,/g, ',');
}

/* ------------------------------------------------------------------ READINESS, IN TWO VOICES
   The Operator reads the blocker; the driver reads one plain instruction. Keyed by the phone
   verdict phone-readiness.mjs already gives (state + why), never re-judged here. */
const PHONE_BLOCKER = {
  NEEDS_PHONE: { label: 'PHONE NOT SET UP', driver: 'Open HSF on your phone with Wi-Fi and pick your name so your route can download.' },
  ROUTE_STALE: { label: 'ROUTE NOT DOWNLOADED', driver: 'Open HSF tonight while you have Wi-Fi or signal so your route downloads. Nothing downloads at the barn.' },
  UPDATE_REQUIRED: { label: 'PHONE NEEDS CURRENT APP', driver: 'Open HSF on Wi-Fi tonight, close it, and open it again so it updates.' },
  OFFLINE_PACKET_INCOMPLETE: { label: 'APP NOT READY OFFLINE', driver: 'Open HSF on Wi-Fi tonight and leave it open for a minute so it works with no signal.' },
  UNKNOWN: { label: 'PHONE NOT CHECKED', driver: 'Open HSF tonight while you have signal so your route is on your phone.' }
};
export function phoneBlocker(row) {
  if (!row || row.ready || row.state === 'READY') return null;
  const b = PHONE_BLOCKER[row.state] || PHONE_BLOCKER.UNKNOWN;
  /* A phone that cannot save anything is not fixed by a text: it is Bray's, and the driver line says nothing. */
  const machinery = row.why === 'CANNOT_SAVE';
  return { code: 'PHONE', label: machinery ? 'PHONE CANNOT SAVE' : b.label, operator: row.action || null,
    driver_line: machinery ? null : b.driver, owner: machinery ? 'BRAY' : 'LYLE', blocks_copy: false };
}

/* ------------------------------------------------------------------ THE MATERIAL INPUTS
   Everything a draft says or depends on, in a canonical order, so the same day hashes the same and
   any change that would change a text, or the plan under it, changes the hash. Phone readiness is
   in by VERDICT only: a phone checking in again is not a change, a phone becoming ready is. */
export function packetBasis(f) {
  const plan = f.plan;
  return {
    date: f.date,
    travel_basis: plan ? plan.plan_kind : null,
    routes: plan ? plan.assignments.map((a) => ({
      driver_id: a.driver_id, route_id: a.route_id, version: a.route_version,
      barn: a.starts_at_barn, finishes: a.finishes,
      loads: a.load_segments.map((s) => [s.segment, s.is_reload, s.at_home_base, s.load_point_name || null,
        s.loading_starts, s.leaves_barn, s.back_at_barn, s.count || null, s.count_target_pieces ?? null]),
      stops: a.stops.map((s) => [s.order_id, s.stop_sequence, s.load_index, s.time_commitment || null])
    })) : [],
    orders: (f.ordersOnDate || []).map((o) => [o.id, o.order_status, o.time_commitment || null]).sort(),
    availability: (f.availability || []).map((r) => [r.driver_id, r.response, r.requested_start || null,
      r.estimated_end || null, Number(r.end_is_hard) || 0, r.end_basis || null, r.commit_offer_id || null,
      r.alt_status || null]).sort(),
    trucks: Object.keys(f.trucks || {}).sort().map((k) => [k, f.trucks[k].id, f.trucks[k].capacity]),
    phones: (f.phones || []).map((p) => [p.driver_id, p.state, p.why || null]).sort(),
    gear: (f.gear || []).map((g) => [g.driver_id, g.item_key, g.state]).sort(),
    changed_since_sent: (f.repair && f.repair.reasons || []).map((r) => [r.kind, r.order_id || r.driver_id || null]).sort()
  };
}
/* 64 bits of FNV-1a over the canonical JSON, as hex. Deterministic in the Worker and in Node. */
export function fingerprintOf(basis) {
  const s = JSON.stringify(basis);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/* ------------------------------------------------------------------ ONE DRIVER */
const GEAR_LINE = 'Bring your own strap and wheelbarrow. HSF’s spare gear is only for emergencies. Strap and check the load every time you leave the barn.';
const APP_LINE = 'In the app: tap GO when you leave the barn, follow it at every stop, record the count and how they paid, and tap FINISH DAY when you are back.';
const GEAR_ITEMS = ['STRAPS', 'WHEELBARROW'];

function loadWords(seg) {
  if (!seg) return null;
  if (seg.count === 'COUNT' && Number(seg.count_target_pieces) > 0) return 'count ' + seg.count_target_pieces + ' pieces onto the truck';
  if (seg.count === 'NO_COUNT') return 'fill the truck, nothing to count';
  return null;
}

export function driverPacket(a, f) {
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  const first = firstName(a.driver_name);
  const blockers = [], missing = [];
  const segs = a.load_segments || [];
  const last = segs[segs.length - 1] || null;
  const barnMin = clockMin(a.starts_at_barn);

  /* The barn time is an instruction, not a forecast: without it there is no draft. */
  if (barnMin === null) {
    missing.push('Barn arrival time: the sent plan has no schedule for this route.');
    blockers.push({ code: 'BARN_TIME', label: 'BARN TIME UNKNOWN', operator: 'The sent plan has no barn time for ' + first +
      '. Send the day again from the plan so it carries times, or tell ' + first + ' the time yourself.', blocks_copy: true, owner: 'BRAY' });
  }
  const back = (last && last.back_at_barn) || a.finishes || null;
  /* A day re-sent from a repair keeps each stop's planned times but not the barn return. The last
     delivery's planned finish is still the plan's own fact; the drive home is not, and is not added. */
  const lastDep = Math.max(-1, ...(a.stops || []).map((x) => (Number.isFinite(x.planned_departure_min) ? x.planned_departure_min : -1)));
  const lastDone = !back && lastDep >= 0 ? clockOf(lastDep) : null;
  if (!back) missing.push('Return time: not in the sent plan' + (lastDone ? '; the last delivery should be done about ' + lastDone + '.' : '.'));

  const phone = phoneBlocker((f.phones || []).find((p) => p.driver_id === a.driver_id));
  /* The phone verdict's own action, addressed by this packet's first name. */
  if (phone && phone.operator) phone.operator = phone.operator.replace(/^Ask \S+ to /, 'Ask ' + first + ' to ');
  if (phone) blockers.push(phone);
  const truck = (f.trucks || {})[a.driver_id];
  if (!truck || truck.capacity === null || truck.capacity === undefined) {
    blockers.push({ code: 'TRUCK', label: 'TRUCK CAPACITY UNKNOWN', operator: first + '’s truck for this day has no size HSF can plan with.', blocks_copy: false, owner: 'BRAY' });
  }
  const av = (f.availability || []).find((r) => r.driver_id === a.driver_id);
  if (!av || av.response !== 'YES') {
    blockers.push({ code: 'HOURS', label: 'WORK WINDOW NOT ACCEPTED', operator: first + ' has not said yes to this day.', blocks_copy: true, owner: 'LYLE' });
  } else if (String(av.alt_status || '').toUpperCase() === 'PROPOSED') {
    blockers.push({ code: 'HOURS', label: 'WORK WINDOW NOT ACCEPTED', operator: first + ' has not accepted the hours offered for this day.', blocks_copy: true, owner: 'LYLE' });
  }
  /* Gear is confirmed in the app on the morning itself; before then it is a reminder, not a gap. */
  if (f.isToday && !f.departed.has(a.driver_id)) {
    const confirmed = new Set((f.gear || []).filter((g) => g.driver_id === a.driver_id && g.state === 'CONFIRMED').map((g) => g.item_key));
    const open = GEAR_ITEMS.filter((k) => !confirmed.has(k));
    if (open.length) blockers.push({ code: 'GEAR', label: 'REQUIRED GEAR UNCONFIRMED', operator: first + ' has not confirmed ' +
      open.map((k) => (k === 'STRAPS' ? 'the strap' : 'the wheelbarrow')).join(' or ') + ' in the app.', blocks_copy: false, owner: 'LYLE' });
  }

  /* THE TEXT. Customers stay in the app; the text is the day's shape. */
  const deliveries = (a.stops || []).length;
  const reloads = segs.filter((s) => s.is_reload);
  const lines = ['Hi ' + first + ', here is ' + weekday(f.date) + ' (' + dayWords(f.date).split(' ').slice(1).join(' ') + ').'];
  if (barnMin !== null) {
    const firstLoad = loadWords(segs[0]);
    lines.push('Be at the barn at ' + a.starts_at_barn + '.' + (firstLoad ? ' First load: ' + firstLoad + '.' : ''));
  }
  lines.push(deliveries + (deliveries === 1 ? ' delivery' : ' deliveries') + (reloads.length ? ' over ' + segs.length + ' loads.' : '.'));
  for (const r of reloads) {
    const where = r.at_home_base === false ? 'reload at ' + (r.load_point_name || 'the reload point') : 'come back to the barn to reload';
    const prev = segs.find((s) => s.segment === r.segment - 1);
    const when = (prev && prev.back_at_barn) || r.loading_starts;
    lines.push('Then ' + where + (when ? ' ' + about + when : '') + (r.leaves_barn ? ' and head out again ' + about + r.leaves_barn : '') + '.');
  }
  if (back) lines.push('Expected back at the barn ' + about + back + '.');
  else if (lastDone) lines.push('Last delivery should be done about ' + lastDone + '.');
  lines.push(GEAR_LINE);
  if (phone && phone.driver_line) lines.push(phone.driver_line);
  lines.push(APP_LINE);

  const blocked = blockers.some((b) => b.blocks_copy);
  return {
    driver_id: a.driver_id, driver_name: a.driver_name, first_name: first, route_id: a.route_id, route_version: a.route_version,
    barn_at: a.starts_at_barn || null, back_at: back, last_delivery_at: lastDone, deliveries, loads: segs.length, reloads: reloads.length,
    blockers, missing,
    ready: blockers.length === 0,
    can_copy: !blocked,
    text: blocked ? null : plainText(lines.join('\n'))
  };
}

/* ------------------------------------------------------------------ THE TIMELINE */
export function dayTimeline(f) {
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  const ev = [];
  const add = (at, who, what) => { const m = clockMin(at); if (m !== null) ev.push({ min: m, at, who, what }); };
  for (const a of f.plan.assignments) {
    const who = firstName(a.driver_name);
    add(a.starts_at_barn, who, 'at the barn');
    const segs = a.load_segments || [];
    for (const s of segs) {
      const lw = loadWords(s);
      const place = s.at_home_base === false ? ' at ' + (s.load_point_name || 'the reload point') : '';
      add(s.loading_starts, who, (s.is_reload ? 'reloads' : 'loads') + place + (lw ? ' (' + lw + ')' : ''));
      const n = (a.stops || []).filter((x) => Number(x.load_index) === Number(s.segment)).length;
      add(s.leaves_barn, who, 'taps GO, ' + n + (n === 1 ? ' delivery' : ' deliveries'));
      const isLast = s === segs[segs.length - 1];
      add(s.back_at_barn, who, isLast ? 'back at the barn, return list and FINISH DAY' : 'back at the barn');
    }
    if (!segs.length || !segs[segs.length - 1].back_at_barn) add(a.finishes, who, 'finishes, return list and FINISH DAY');
  }
  ev.sort((x, y) => x.min - y.min || x.who.localeCompare(y.who));
  return ev.map((e) => ({ at: e.at, who: e.who, what: e.what, estimate: !!about }));
}

/* ------------------------------------------------------------------ LYLE */
export function lylePacket(f, drivers, timeline) {
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  const arrivals = drivers.filter((d) => clockMin(d.barn_at) !== null).slice().sort((x, y) => clockMin(x.barn_at) - clockMin(y.barn_at));
  const returns = drivers.filter((d) => clockMin(d.back_at) !== null).slice().sort((x, y) => clockMin(x.back_at) - clockMin(y.back_at));
  const doneOnly = drivers.filter((d) => clockMin(d.back_at) === null && d.last_delivery_at);
  const firstIn = arrivals[0] || null, lastBack = returns[returns.length - 1] || null;
  const missing = [];
  if (arrivals.length < drivers.length) missing.push('Barn time missing for ' + drivers.filter((d) => clockMin(d.barn_at) === null).map((d) => d.first_name).join(', ') + '.');
  if (returns.length < drivers.length) missing.push('Return time missing for ' + drivers.filter((d) => clockMin(d.back_at) === null).map((d) => d.first_name).join(', ') + '.');
  /* HSF does not record who opens the barn, and this packet will not guess it. */
  missing.push('Not recorded in HSF: who opens the barn for the first arrival.');

  /* Where the plan itself puts a person: wood brought to a reload point away from the barn. */
  const ownerTasks = [];
  for (const a of f.plan.assignments) {
    for (const s of a.load_segments || []) {
      if (s.is_reload && s.at_home_base === false) {
        ownerTasks.push('Bring wood for ' + firstName(a.driver_name) + '’s load ' + s.segment + ' to ' + (s.load_point_name || 'the reload point') +
          (s.loading_starts ? ' by ' + about + s.loading_starts : '') + '.');
      }
    }
  }
  /* Lyle's: the readiness gaps a text to a driver fixes. Each driver's own draft already says how. */
  const exceptions = [];
  for (const d of drivers) for (const b of d.blockers) {
    if (b.owner !== 'LYLE') continue;
    exceptions.push(d.first_name + ': ' + b.label.toLowerCase() + (b.driver_line ? ' (their text says what to do; check it clears).' : '.'));
  }
  const reloadLines = [];
  for (const a of f.plan.assignments) for (const s of a.load_segments || []) {
    if (!s.is_reload) continue;
    reloadLines.push(firstName(a.driver_name) + ' reloads' + (s.at_home_base === false ? ' at ' + (s.load_point_name || 'the reload point') : ' at the barn') +
      (s.loading_starts ? ' ' + about + s.loading_starts : ''));
  }
  const lines = [weekday(f.date) + ' ' + dayWords(f.date).split(' ').slice(1).join(' ') + ', the day as sent.'];
  if (firstIn) lines.push('First driver at the barn: ' + firstIn.first_name + ' at ' + firstIn.barn_at + '.');
  if (arrivals.length > 1) lines.push('Arrivals: ' + arrivals.map((d) => d.first_name + ' ' + d.barn_at).join(', ') + '.');
  const loading = timeline.filter((e) => /^loads/.test(e.what));
  if (loading.length) lines.push('Loading: ' + loading.map((e) => e.who + ' ' + e.at).join(', ') + '. Drivers load and count themselves from the app.');
  if (reloadLines.length) lines.push('Reloads: ' + reloadLines.join(', ') + '.');
  lines.push(ownerTasks.length ? 'You are needed: ' + ownerTasks.join(' ') : 'The plan does not need you to load or bring wood.');
  if (exceptions.length) lines.push('To handle: ' + exceptions.join(' '));
  lines.push('Not on you: loading, counting, customer arrival texts and stop order. Drivers and the app do those.');
  if (returns.length) lines.push('Back at the barn: ' + returns.map((d) => d.first_name + ' ' + about + d.back_at).join(', ') + '.');
  if (doneOnly.length) lines.push('Last deliveries done (return time not in the plan): ' + doneOnly.map((d) => d.first_name + ' about ' + d.last_delivery_at).join(', ') + '.');
  if (lastBack) lines.push('Last barn task: ' + lastBack.first_name + ' back ' + about + lastBack.back_at + ', return list and FINISH DAY. The barn should be clear then.');
  if (about) lines.push('Times are estimates: the stop order was not checked against a map.');

  return {
    first_arrival: firstIn ? { who: firstIn.first_name, at: firstIn.barn_at } : null,
    last_barn_task: lastBack ? { who: lastBack.first_name, at: lastBack.back_at, what: 'return list and FINISH DAY' } : null,
    barn_clear_at: lastBack ? lastBack.back_at : null,
    needed_for: ownerTasks,
    exceptions,
    missing,
    text: plainText(lines.join('\n'))
  };
}

/* ------------------------------------------------------------------ THE WHOLE PACKET, PURE */
export function buildDayPacket(f) {
  const basis = packetBasis(f);
  const fingerprint = fingerprintOf(basis);
  if (!f.plan) {
    return { date: f.date, fingerprint, status: 'NO_ROUTES', can_copy: false,
      says: 'No route has been sent for ' + dayWords(f.date) + ' yet. Send the day first; the texts come from the routes as sent.',
      drivers: [], lyle: null, timeline: [] };
  }
  const drivers = f.plan.assignments.map((a) => driverPacket(a, f));
  const timeline = dayTimeline(f);
  const lyle = lylePacket(f, drivers, timeline);
  const changed = !!(f.repair && f.repair.needed);
  return {
    date: f.date, fingerprint,
    status: changed ? 'PLAN_CHANGED' : 'CURRENT',
    /* The day moved after it was sent: nothing may be copied until the new routes are sent. */
    can_copy: !changed,
    says: changed ? 'The day changed after the routes were sent. Review and send the updated routes, then regenerate these texts.' : null,
    changes: changed ? f.repair.reasons.map((r) => r.what) : [],
    plan_kind: f.plan.plan_kind, plan_kind_label: f.plan.plan_kind_label,
    times_are_estimates: f.plan.plan_kind !== 'ROUTE',
    drivers: drivers.map((d) => (changed ? { ...d, can_copy: false } : d)),
    lyle: changed ? { ...lyle, can_copy: false } : { ...lyle, can_copy: true },
    timeline,
    sends: 'NOTHING: these are drafts. HSF sends no text.'
  };
}

/* ------------------------------------------------------------------ THE FACTS, READ ONCE */
export async function dayPacketFacts(db, date, { env = null, requestUrl = null, now = Date.now() } = {}) {
  const plan = await committedPlan(db, date);
  const repair = plan ? await repairSignals(db, date, plan) : { needed: false, reasons: [] };
  const gen = env ? await currentDriverGeneration(env, requestUrl, now).catch(() => null) : null;
  const phones = plan ? await phoneReadinessForDay(db, { date, now, currentGeneration: gen }).catch(() => []) : [];
  const driverIds = plan ? plan.assignments.map((a) => a.driver_id) : [];
  const marks = driverIds.map(() => '?').join(',');
  const availability = driverIds.length ? ((await db.prepare(
    `SELECT driver_id, response, requested_start, estimated_end, end_is_hard, end_basis, commit_offer_id, alt_status
       FROM driver_availability WHERE delivery_date = ? AND driver_id IN (${marks})`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || []) : [];
  const gear = driverIds.length ? ((await db.prepare(
    `SELECT driver_id, item_key, state FROM driver_readiness
      WHERE delivery_date = ? AND driver_id IN (${marks}) AND item_key IN ('STRAPS', 'WHEELBARROW')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || []) : [];
  const departed = new Set(driverIds.length ? ((await db.prepare(
    `SELECT driver_id FROM route_departures WHERE delivery_date = ? AND driver_id IN (${marks})`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || []).map((r) => r.driver_id) : []);
  const truckMap = await trucksByDriver(db, { date }).catch(() => new Map());
  const trucks = {};
  for (const id of driverIds) {
    const t = truckMap.get(id) || null;
    trucks[id] = { id: t ? t.id : null, capacity: t ? planningCapacityOf(t) : null };
  }
  /* Every live order on the date: an order moved here or away, added or cancelled, is a change. */
  const { results: ordersOnDate = [] } = await db.prepare(
    `SELECT id, order_status, time_commitment FROM orders
      WHERE COALESCE(planned_date, requested_date) = ? AND archived_at IS NULL
        AND COALESCE(pre_cutover, 0) = 0 AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND practice_session_id IS NULL AND order_status <> 'CANCELED'`
  ).bind(date).all().catch(() => ({ results: [] }));
  return { date, plan, repair, phones, availability, gear, departed, trucks, ordersOnDate,
    isToday: date === businessToday(now) };
}
