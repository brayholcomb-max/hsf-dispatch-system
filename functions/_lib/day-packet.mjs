/* THE DAY PACKET: THE DRIVER GROUP TEXT AND LYLE'S TEXT, DRAFTED FROM THE PLAN AS SENT
 * (day-packet-1, 2026-10-02; reshaped by owner-review-train-3, 2026-10-08).
 *
 * WHAT IT REPLACES. After a day is sent, Bray assembled the drivers' text and Lyle's plan by hand:
 * the route board for who drives and in what order, the plan for barn and reload times, the phone
 * list for who still has to open the app, the truck list, and the SOP for the gear line. Every one of
 * those texts silently went out of date the moment the day changed.
 *
 * WHAT IT IS. Two drafts, built from the truth HSF already keeps, never sent by HSF:
 *   DRIVER_GROUP   one text for the drivers' group chat: the date, each driver's barn arrival,
 *                  planned departure and place in the loading order; one truck in the barn at a time;
 *                  help load, count and strap; bring your own wheelbarrow and strap (unless a
 *                  date-specific exception is recorded for that driver); app ready and phone charged;
 *                  GO only when actually leaving; reload times; expected returns; FINISH DAY; "if a
 *                  price in the app looks wrong, text Bray".
 *   LYLE           short: when Lyle must be at the barn, the first driver and the later arrivals, the
 *                  loading order, what drivers handle themselves, when he is out of the barn, the
 *                  reloads and the piles to stage before then, expected returns, and only the true
 *                  exceptions to watch.
 * Sources, each used once and never re-judged here:
 *   committedPlan()        the day AS SENT: who drives, which load, the approved barn / reload /
 *                          return clock, count or no count, the plan version (committed-plan.mjs);
 *   repairSignals()        whether the world moved after the day was sent (committed-plan.mjs);
 *   phoneReadinessForDay() each driver's phone, one verdict and one action (phone-readiness.mjs);
 *   driver_availability, trucks, day-of gear confirmations, the crew intent's OWNER OUT BY;
 *   day_packet_equipment   the date-specific "this driver has HSF's wheelbarrow / strap" exception.
 *
 * NEVER INVENTED. A time the plan does not hold is left out of the draft and marked, in the draft
 * itself and visibly, as "(not in the plan yet)": the owner sees exactly which sentence has the hole
 * and fixes the plan or the sentence. A draft carrying that marker cannot be recorded as sent until
 * the marker is gone (the store enforces it). Times from a plan whose stop order was not
 * road-checked are said with "about"; a barn arrival is an instruction and never gets "about".
 *
 * NEVER STALE WITHOUT SAYING SO. `fingerprint` is a hash of the draft's own words (the optional
 * weather line excluded). A packet someone said they sent is compared against the day's current
 * fingerprint: any difference is STALE, NEW PLAN, with a regenerated draft that is NOT SENT. The old
 * text stays as the record of what was sent; HSF never sends the new one and never pretends the old
 * one is current. See day-packet-store.mjs for the lifecycle.
 *
 * Pure builders: no write, no send. No customer detail in any text except a referral line (a stop's customer is
 * named when a driver referred them, owner 10/8). */
import { committedPlan, repairSignals } from './committed-plan.mjs';
import { phoneReadinessForDay, currentDriverGeneration } from './phone-readiness.mjs';
import { trucksByDriver, planningCapacityOf } from './trucks.mjs';
import { businessToday } from './business-date.mjs';
import { isStaleToday } from './readiness.mjs';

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


/* ------------------------------------------------------------------ THE MARKER */
/* What the owner sees where the plan does not hold a fact. Exact words: the store refuses to record a
   draft as sent while they are still in it. */
export const GAP = '(not in the plan yet)';
export const KINDS = Object.freeze(['DRIVER_GROUP', 'LYLE']);
export const KIND_WORDS = Object.freeze({ DRIVER_GROUP: 'DRIVER GROUP TEXT', LYLE: 'LYLE TEXT' });
const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];

/* ------------------------------------------------------------------ FINGERPRINT */
/* 64 bits of FNV-1a over a string, as hex. Deterministic in the Worker and in Node. */
export function fingerprintOf(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/* ------------------------------------------------------------------ ONE DRIVER'S FACTS */
const GEAR_ITEMS = ['STRAPS', 'WHEELBARROW'];

function loadWords(seg) {
  if (!seg) return null;
  if (seg.count === 'COUNT' && Number(seg.count_target_pieces) > 0) return 'count ' + seg.count_target_pieces + ' pieces onto the truck';
  if (seg.count === 'NO_COUNT') return 'fill the truck, nothing to count';
  return null;
}

/* The equipment exception for one driver, as stored: { hsf_wheelbarrow, hsf_strap, note } or null. */
function equipmentOf(f, driverId) {
  const e = (f.equipment || []).find((x) => x.driver_id === driverId);
  if (!e || (!Number(e.hsf_wheelbarrow) && !Number(e.hsf_strap))) return null;
  return { hsf_wheelbarrow: !!Number(e.hsf_wheelbarrow), hsf_strap: !!Number(e.hsf_strap), note: e.note ? String(e.note).trim() || null : null };
}
function equipmentWords(e) {
  const items = [e.hsf_wheelbarrow ? 'wheelbarrow' : null, e.hsf_strap ? 'strap' : null].filter(Boolean);
  return 'HSF\'s ' + items.join(' and ');
}

/* Everything the two texts and the Operator's sheet need about one driver, from the sent plan. */
export function driverFacts(a, f) {
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  const first = firstName(a.driver_name);
  const blockers = [], missing = [];
  const segs = a.load_segments || [];
  const last = segs[segs.length - 1] || null;
  const barnMin = clockMin(a.starts_at_barn);
  const firstSeg = segs[0] || null;
  const outAt = (firstSeg && firstSeg.leaves_barn) || null;
  const loadAt = (firstSeg && firstSeg.loading_starts) || null;

  if (barnMin === null) missing.push('Barn arrival time for ' + first + ': the sent plan has no schedule for this route.');
  if (clockMin(outAt) === null) missing.push('Departure time for ' + first + ': not in the sent plan.');
  const back = (last && last.back_at_barn) || a.finishes || null;
  /* A day re-sent from a repair keeps each stop's planned times but not the barn return. The last
     delivery's planned finish is still the plan's own fact; the drive home is not, and is not added. */
  const lastDep = Math.max(-1, ...(a.stops || []).map((x) => (Number.isFinite(x.planned_departure_min) ? x.planned_departure_min : -1)));
  const lastDone = !back && lastDep >= 0 ? clockOf(lastDep) : null;
  if (!back) missing.push('Return time for ' + first + ': not in the sent plan' + (lastDone ? '; the last delivery should be done about ' + lastDone + '.' : '.'));

  const phone = phoneBlocker((f.phones || []).find((p) => p.driver_id === a.driver_id));
  if (phone && phone.operator) phone.operator = phone.operator.replace(/^Ask \S+ to /, 'Ask ' + first + ' to ');
  if (phone) blockers.push(phone);
  const truck = (f.trucks || {})[a.driver_id];
  if (!truck || truck.capacity === null || truck.capacity === undefined) {
    blockers.push({ code: 'TRUCK', label: 'TRUCK CAPACITY UNKNOWN', operator: first + '\'s truck for this day has no size HSF can plan with.', owner: 'BRAY' });
  }
  const av = (f.availability || []).find((r) => r.driver_id === a.driver_id);
  if (!av || av.response !== 'YES') {
    blockers.push({ code: 'HOURS', label: 'WORK WINDOW NOT ACCEPTED', operator: first + ' has not said yes to this day.', owner: 'LYLE' });
  } else if (String(av.alt_status || '').toUpperCase() === 'PROPOSED') {
    blockers.push({ code: 'HOURS', label: 'WORK WINDOW NOT ACCEPTED', operator: first + ' has not accepted the hours offered for this day.', owner: 'LYLE' });
  }
  /* Gear is confirmed in the app on the morning itself; before then it is a reminder, not a gap. */
  if (f.isToday && !(f.departed || new Set()).has(a.driver_id)) {
    const confirmed = new Set((f.gear || []).filter((g) => g.driver_id === a.driver_id && g.state === 'CONFIRMED').map((g) => g.item_key));
    const open = GEAR_ITEMS.filter((k) => !confirmed.has(k));
    if (open.length) blockers.push({ code: 'GEAR', label: 'REQUIRED GEAR UNCONFIRMED', operator: first + ' has not confirmed ' +
      open.map((k) => (k === 'STRAPS' ? 'the strap' : 'the wheelbarrow')).join(' or ') + ' in the app.', owner: 'LYLE' });
  }

  const reloads = segs.filter((s) => s.is_reload).map((r) => {
    const prev = segs.find((s) => s.segment === r.segment - 1);
    return { segment: r.segment, at_home_base: r.at_home_base !== false, load_point_name: r.load_point_name || null,
      /* When the truck is back to reload at the barn: the previous load's return, else the loading start. */
      back_at: (prev && prev.back_at_barn) || null, loading_starts: r.loading_starts || null, leaves_barn: r.leaves_barn || null,
      pieces: r.count === 'COUNT' && Number(r.count_target_pieces) > 0 ? Number(r.count_target_pieces) : null,
      count: r.count || null };
  });
  const deliveries = (a.stops || []).length;
  return {
    driver_id: a.driver_id, driver_name: a.driver_name, first_name: first, route_id: a.route_id, route_version: a.route_version,
    barn_at: a.starts_at_barn || null, load_at: loadAt, out_at: outAt, back_at: back, last_delivery_at: lastDone,
    deliveries, loads: segs.length, reloads, about,
    first_load: loadWords(firstSeg),
    equipment: equipmentOf(f, a.driver_id),
    blockers, missing, ready: blockers.length === 0 && missing.length === 0
  };
}

/* The order the trucks load in the barn: first loading start, then barn arrival, then name. A driver
   whose loading time the plan does not hold goes last and is marked. */
export function loadingOrder(drivers) {
  const key = (d) => { const l = clockMin(d.load_at); return l !== null ? l : clockMin(d.barn_at); };
  const known = drivers.filter((d) => key(d) !== null).slice().sort((x, y) => key(x) - key(y) || x.first_name.localeCompare(y.first_name));
  const unknown = drivers.filter((d) => key(d) === null);
  return { known, unknown };
}

/* ------------------------------------------------------------------ REFERRALS (owner, 10/8)
   "Referrals will ALWAYS go to the kids that get them." A stop whose order was referred by a driver is said in
   both texts, where the day is listed: "<Customer> is <Driver>'s referral" and, when somebody else drives it
   (the owner's explicit override), who does. Read from the orders in the sent plan; a customer name is the
   order's own (a fixture "ZZ" prefix is not a name). The line is part of the draft, so a referral set or
   cleared after a text was sent makes that text STALE, NEW PLAN like any other change to what drivers read. */
export function referralLines(f) {
  const out = [];
  if (!f.plan) return out;
  const byOrder = new Map((f.referrals || []).map((r) => [String(r.order_id), r]));
  if (!byOrder.size) return out;
  for (const a of f.plan.assignments) {
    for (const st of (a.stops || [])) {
      const r = byOrder.get(String(st.order_id));
      if (!r) continue;
      const customer = String(st.customer_name || r.customer_name || 'A customer').replace(/^zz\s+/i, '').trim() || 'A customer';
      const referrer = firstName(r.driver_name);
      const driver = firstName(a.driver_name);
      out.push({ order_id: st.order_id, customer, referrer, driver, with_referrer: String(a.driver_id) === String(r.driver_id) });
    }
  }
  return out.sort((x, y) => x.referrer.localeCompare(y.referrer) || x.customer.localeCompare(y.customer));
}
function referralWords(lines) {
  return lines.map((l) => 'Referred by ' + l.referrer + ': ' + l.customer + ' is ' + l.referrer + '\u2019s referral' +
    (l.with_referrer ? '' : ', delivered by ' + l.driver + ' this time')).join('; ');
}

/* ------------------------------------------------------------------ THE DRIVER GROUP TEXT */
export function driverGroupText(f, drivers, { weather = null } = {}) {
  const dw = dayWords(f.date);
  const lines = ['Drivers, ' + dw + '.'];
  const { known, unknown } = loadingOrder(drivers);
  const place = new Map();
  [...known, ...unknown].forEach((d, i) => place.set(d.driver_id, i));
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  for (const d of drivers) {
    const barn = clockMin(d.barn_at) !== null ? d.barn_at : GAP;
    const out = clockMin(d.out_at) !== null ? about + d.out_at : GAP;
    const pos = unknown.includes(d) || drivers.length < 2 ? '' : ' Loads ' + (ORDINAL[place.get(d.driver_id)] || (place.get(d.driver_id) + 1) + 'th') + '.';
    lines.push(d.first_name + ': at the barn ' + barn + ', out ' + out + '.' + pos);
  }
  const reloadLines = [];
  for (const d of drivers) for (const r of d.reloads) {
    if (r.at_home_base) {
      reloadLines.push(d.first_name + ' back at the barn ' + (r.back_at ? about + r.back_at : GAP) + ', out again ' + (r.leaves_barn ? about + r.leaves_barn : GAP));
    } else {
      reloadLines.push(d.first_name + ' reloads at ' + (r.load_point_name || 'the reload point') + ' ' + (r.loading_starts ? about + r.loading_starts : GAP));
    }
  }
  if (reloadLines.length) lines.push('Reloads: ' + reloadLines.join('; ') + '.');
  const backs = drivers.filter((d) => clockMin(d.back_at) !== null).slice().sort((x, y) => clockMin(x.back_at) - clockMin(y.back_at));
  const noBack = drivers.filter((d) => clockMin(d.back_at) === null);
  lines.push('Back at the barn: ' + [...backs.map((d) => d.first_name + ' ' + about + d.back_at), ...noBack.map((d) => d.first_name + ' ' + GAP)].join(', ') + '.');
  const refs = referralLines(f);
  if (refs.length) lines.push('Referrals go to the driver who referred them. ' + referralWords(refs) + '.');
  lines.push('One truck in the barn at a time. Park clear until it is yours.');
  lines.push('Help each other load, count and strap.');
  const ex = drivers.filter((d) => d.equipment);
  lines.push('Bring your own wheelbarrow and strap.' + (ex.length
    ? ' Exception today: ' + ex.map((d) => d.first_name + ' has ' + equipmentWords(d.equipment) + (d.equipment.note ? ' (' + d.equipment.note + ')' : '')).join('; ') + '.' : ''));
  lines.push('Before you leave home: the HSF app open with your name picked and the route downloaded, saved so it works with no signal, and your phone charged.');
  lines.push('Tap GO only when you are actually leaving the barn.');
  lines.push('Tap FINISH DAY when you are back.');
  lines.push('If a price in the app looks wrong, text Bray.');
  const body = plainText(lines.join('\n'));
  const w = weather ? plainText(String(weather).trim()) : '';
  return { body, text: w ? body + '\n' + w : body };
}

/* ------------------------------------------------------------------ LYLE'S TEXT */
/* When Lyle is out of the barn: the end of the last load that is loaded AT the barn (the owner's barn
   work is every load and reload, loading time included: crew-intent.mjs). Null when the plan does not hold it. */
export function ownerOutOf(f) {
  let best = null;
  for (const a of f.plan.assignments) for (const s of a.load_segments || []) {
    if (s.at_home_base === false) continue;
    const m = clockMin(s.leaves_barn);
    if (m !== null && (best === null || m > best.min)) best = { min: m, at: s.leaves_barn };
  }
  return best;
}

export function lyleText(f, drivers, timeline, { weather = null } = {}) {
  const about = f.plan.plan_kind === 'ROUTE' ? '' : 'about ';
  const arrivals = drivers.filter((d) => clockMin(d.barn_at) !== null).slice().sort((x, y) => clockMin(x.barn_at) - clockMin(y.barn_at) || x.first_name.localeCompare(y.first_name));
  const noArrival = drivers.filter((d) => clockMin(d.barn_at) === null);
  const firstIn = arrivals[0] || null;
  const lines = ['Lyle, ' + dayWords(f.date) + ', the plan as sent.'];
  lines.push(firstIn ? 'Be at the barn by ' + firstIn.barn_at + ', when ' + firstIn.first_name + ' arrives.' : 'Be at the barn by ' + GAP + '.');
  lines.push('First driver: ' + (firstIn ? firstIn.first_name + ' ' + firstIn.barn_at : GAP) +
    (arrivals.length > 1 ? '. Later: ' + arrivals.slice(1).map((d) => d.first_name + ' ' + d.barn_at).join(', ') : '') +
    (noArrival.length ? (arrivals.length > 1 ? ', ' : '. Later: ') + noArrival.map((d) => d.first_name + ' ' + GAP).join(', ') : '') + '.');
  const { known, unknown } = loadingOrder(drivers);
  if (drivers.length > 1) {
    lines.push('Loading order: ' + [...known.map((d) => d.first_name), ...unknown.map((d) => d.first_name + ' ' + GAP)].join(', then ') +
      '. One truck in the barn at a time; the others park clear.');
  } else lines.push('One truck in the barn at a time.');
  const ex = drivers.filter((d) => d.equipment);
  lines.push('Drivers load, count, strap and run the app themselves, and bring their own wheelbarrow and strap' +
    (ex.length ? ' (' + ex.map((d) => d.first_name + ' has ' + equipmentWords(d.equipment) + ' today').join('; ') + ')' : '') + '.');
  const refs = referralLines(f);
  if (refs.length) lines.push('Referrals: ' + referralWords(refs) + '.');
  const out = ownerOutOf(f);
  lines.push('You are out of the barn ' + (out ? about + out.at + ', after the last load at the barn' : GAP) + '.');
  /* Reloads at the barn happen inside his barn work (owner-out is the end of the last of them), so each one is
     a pile to stage before he is out. A reload away from the barn is wood he brings there. */
  const staged = [], bring = [];
  for (const d of drivers) for (const r of d.reloads) {
    const pile = r.pieces ? r.pieces + ' pieces' : (r.count === 'NO_COUNT' ? 'a full truck, nothing to count' : 'the load');
    if (r.at_home_base) {
      const when = r.back_at || r.loading_starts;
      staged.push(d.first_name + ' ' + (when ? about + when : GAP) + ': stage ' + pile + ' at the barn');
    } else {
      bring.push(d.first_name + ' ' + (r.loading_starts ? about + r.loading_starts : GAP) + ': ' + pile + ' to ' + (r.load_point_name || 'the reload point'));
    }
  }
  if (staged.length) lines.push('Reloads before you are out: ' + staged.join('; ') + '.');
  if (bring.length) lines.push('Wood you bring to a reload point: ' + bring.join('; ') + '.');
  const backs = drivers.filter((d) => clockMin(d.back_at) !== null).slice().sort((x, y) => clockMin(x.back_at) - clockMin(y.back_at));
  const noBack = drivers.filter((d) => clockMin(d.back_at) === null);
  lines.push('Back at the barn: ' + [...backs.map((d) => d.first_name + ' ' + about + d.back_at), ...noBack.map((d) => d.first_name + ' ' + GAP)].join(', ') + '.');
  /* Only the TRUE exceptions: a driver's own readiness gaps that Lyle chases. Silence is the normal answer. */
  const watch = [];
  for (const d of drivers) for (const b of d.blockers) if (b.owner === 'LYLE') watch.push(d.first_name + ': ' + b.label.toLowerCase());
  /* "To watch" is today's status, not the plan: it follows the world (a phone becoming ready clears it) and
     is therefore outside the fingerprint, like the weather line. Only a change to the plan makes a sent text stale. */
  const body = plainText(lines.join('\n'));
  const tail = [watch.length ? plainText('To watch: ' + watch.join('; ') + '.') : null,
    weather ? plainText(String(weather).trim()) : null].filter(Boolean);
  return { body, text: [body, ...tail].join('\n'), owner_out: out, staged, bring, watch };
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

/* ------------------------------------------------------------------ THE WHOLE PACKET, PURE */
export function buildDayPacket(f) {
  if (!f.plan) {
    return { date: f.date, status: 'NO_ROUTES', can_copy: false, plan_version: null,
      says: 'No route has been sent for ' + dayWords(f.date) + ' yet. Send the day first; the texts are drafted from the routes as sent.',
      drivers: [], texts: {}, timeline: [], weather_line: f.weather || null };
  }
  const drivers = f.plan.assignments.map((a) => driverFacts(a, f));
  const timeline = dayTimeline(f);
  const weather = f.weather || null;
  const group = driverGroupText(f, drivers, { weather });
  const lyle = lyleText(f, drivers, timeline, { weather });
  const changed = !!(f.repair && f.repair.needed);
  const texts = {
    DRIVER_GROUP: { kind: 'DRIVER_GROUP', words: KIND_WORDS.DRIVER_GROUP, text: group.text, fingerprint: fingerprintOf(group.body),
      gaps: (group.body.match(/\(not in the plan yet\)/g) || []).length },
    LYLE: { kind: 'LYLE', words: KIND_WORDS.LYLE, text: lyle.text, fingerprint: fingerprintOf(lyle.body),
      gaps: (lyle.body.match(/\(not in the plan yet\)/g) || []).length, owner_out: lyle.owner_out, staged: lyle.staged }
  };
  return {
    date: f.date,
    status: changed ? 'PLAN_CHANGED' : 'CURRENT',
    plan_version: f.plan.plan_version ?? null,
    /* The day moved after it was sent: the texts would describe routes the drivers will not drive. */
    can_copy: !changed,
    says: changed ? 'The day changed after the routes were sent. Review and send the updated routes; the new drafts appear then.' : null,
    changes: changed ? f.repair.reasons.map((r) => r.what) : [],
    plan_kind: f.plan.plan_kind, plan_kind_label: f.plan.plan_kind_label,
    times_are_estimates: f.plan.plan_kind !== 'ROUTE',
    drivers, texts, timeline, weather_line: weather,
    sends: 'NOTHING: these are drafts. HSF sends no text.'
  };
}

/* ------------------------------------------------------------------ THE FACTS, READ ONCE */
export const WEATHER_KEY = (date) => 'day_packet_weather:' + date;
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
    `SELECT driver_id, item_key, state, confirmed_at FROM driver_readiness
      WHERE delivery_date = ? AND driver_id IN (${marks}) AND item_key IN ('STRAPS', 'WHEELBARROW')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || [])
    /* "In my truck right now" said on an earlier day is not said (release-c gear, readiness.mjs). */
    .map((g) => (isStaleToday(g.item_key, g.state, g.confirmed_at, now) ? { ...g, state: 'PENDING' } : g)) : [];
  const departed = new Set(driverIds.length ? ((await db.prepare(
    `SELECT driver_id FROM route_departures WHERE delivery_date = ? AND driver_id IN (${marks})`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || []).map((r) => r.driver_id) : []);
  const truckMap = await trucksByDriver(db, { date }).catch(() => new Map());
  const trucks = {};
  for (const id of driverIds) {
    const t = truckMap.get(id) || null;
    trucks[id] = { id: t ? t.id : null, capacity: t ? planningCapacityOf(t) : null };
  }
  const equipment = driverIds.length ? ((await db.prepare(
    `SELECT driver_id, hsf_wheelbarrow, hsf_strap, note FROM day_packet_equipment WHERE delivery_date = ? AND driver_id IN (${marks})`
  ).bind(date, ...driverIds).all().catch(() => ({ results: [] }))).results || []) : [];
  /* The sent plan's orders that a driver referred (orders.preferred_driver_id is the order sheet's "Referred by"). */
  const stopIds = plan ? [...new Set(plan.assignments.flatMap((a) => (a.stops || []).map((s) => s.order_id)).filter(Boolean))] : [];
  const refMarks = stopIds.map(() => '?').join(',');
  const referrals = stopIds.length ? ((await db.prepare(
    `SELECT o.id AS order_id, o.customer_name, o.preferred_driver_id AS driver_id, d.display_name AS driver_name
       FROM orders o JOIN drivers d ON d.id = o.preferred_driver_id
      WHERE o.id IN (${refMarks}) AND o.preferred_driver_id IS NOT NULL`
  ).bind(...stopIds).all().catch(() => ({ results: [] }))).results || []) : [];
  const weatherRow = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(WEATHER_KEY(date)).first().catch(() => null);
  let weather = null;
  try { const v = weatherRow ? JSON.parse(weatherRow.value_json) : null; weather = v && typeof v.line === 'string' && v.line.trim() ? v.line.trim() : null; } catch { weather = null; }
  return { date, plan, repair, phones, availability, gear, departed, trucks, equipment, referrals, weather,
    isToday: date === businessToday(now) };
}
