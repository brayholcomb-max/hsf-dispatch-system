/* THE DAY PACKET: THE DRIVER GROUP TEXT AND LYLE'S TEXT, DRAFTED FROM THE PLAN AS SENT
 * (day-packet-1, 2026-10-02; reshaped by owner-review-train-3, 2026-10-08).
 *
 * WHAT IT REPLACES. After a day is sent, Bray assembled the drivers' text and Lyle's plan by hand:
 * the route board for who drives and in what order, the plan for barn and reload times, the phone
 * list for who still has to open the app, the truck list, and the SOP for the gear line. Every one of
 * those texts silently went out of date the moment the day changed.
 *
 * WHAT IT IS. Two drafts, built from the truth HSF already keeps, never sent by HSF:
 *   DRIVER_GROUP   one text for the drivers' group chat, the schedule and nothing else (crew-text-1,
 *                  owner 10/17): per driver the barn time, the stops in order, a reload, done about;
 *                  "not needed this time, thanks!" for everyone who said yes and got no route; one
 *                  closing line. After it is sent, a change offers only what changed.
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
 * Pure builders: no write, no send. The crew text names a stop as first name, last initial and town (owner 10/17);
 * Lyle's text names a customer only on a referral line (owner 10/8). */
import { committedPlan, repairSignals } from './committed-plan.mjs';
import { toldClockFromPlan } from './told-barn-time.mjs';
import { phoneReadinessForDay, currentDriverGeneration } from './phone-readiness.mjs';
import { trucksByDriver, planningCapacityOf } from './trucks.mjs';
import { businessToday } from './business-date.mjs';
import { isStaleToday } from './readiness.mjs';
import { isCanDrive } from './availability-state.mjs';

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
const GEAR_ITEMS = ['STRAPS', 'WHEELBARROW', 'BLOWER_BROOM'];
const GEAR_WORDS = { STRAPS: 'the strap', WHEELBARROW: 'the wheelbarrow', BLOWER_BROOM: 'the blower or broom' };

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
      open.map((k) => GEAR_WORDS[k]).join(' or ') + ' in the app.', owner: 'LYLE' });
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
    /* THE ONE TOLD BARN TIME (operator-walkthrough-fixes-1): the group text, Lyle's text and pay all say the time his phone
       shows, frozen with the route; `plan_barn_at` is the plan's own loading start, kept for the timeline. */
    barn_at: (a.told_barn_at !== undefined ? a.told_barn_at : (a.starts_at_barn ? toldClockFromPlan(a.starts_at_barn) : null)) || null,
    plan_barn_at: a.starts_at_barn || null, load_at: loadAt, out_at: outAt, back_at: back, last_delivery_at: lastDone,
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

/* ------------------------------------------------------------------ THE DRIVER GROUP TEXT (crew-text-1)
   OWNER 2026-10-17: "a lot of these guys get constant confirmation ... don't add another feature just to add a
   feature." The group text was a page of rules every driver already knows (one truck in the barn, tap GO, tap
   FINISH DAY, a price looks wrong) and still left out the one thing Bray typed by hand every night: who each
   driver goes to, in order. It is now the schedule and nothing else, in short lines, one block per driver:

     Sunday Oct 18 schedule

     Silas: at the barn 7:00 AM, loads first.
     1. Mike D. (Cumming) around 8:10
     Reload at the barn around 10:40
     2. Ann S. (Canton) around 11:20
     Done about 1:20 PM.

     Tobin: not needed this time, thanks!

     Everything's in the app. Open it tonight, tap Prepare for tomorrow, bring your wheelbarrow, strap and blower or broom.

   The barn line keeps its exact shape ("Silas: at the barn 7:00 AM"): pay starts at the barn time the sent text
   told him (told-barn-time.mjs reads that line). "loads first" only when more than one truck loads; a reload
   only where the plan has one. A customer is first name and last initial, with the town when the address
   carries one: enough for a driver to recognise the stop, nothing a stranger reading the chat could use.
   Every driver who said YES for the day and got no route gets one line (owner 10/17: nobody who offered
   time goes unanswered). */
/* The blower or broom joined the wheelbarrow and the strap on 2026-10-24 (owner: "Those are all three very important").
   A crew text sent before then ends with the old closing and is still a crew text (isCrewText). */
export const CREW_CLOSING = 'Everything\'s in the app. Open it tonight, tap Prepare for tomorrow, bring your wheelbarrow, strap and blower or broom.';
const CREW_CLOSINGS_BEFORE = ['Everything\'s in the app. Open it tonight, tap Prepare for tomorrow, bring your wheelbarrow and strap.'];
const CREW_UNIT = /^([^:\n]+): (at the barn|not needed)/;
export const notNeededLine = (name) => firstName(name) + ': not needed this time, thanks!';

/* 527 -> "8:47": a stop time is an estimate inside a morning or an afternoon the driver already knows. */
function clockShort(min) {
  const m = Math.round(Number(min)), h = Math.floor(m / 60) % 24;
  return ((h % 12) || 12) + ':' + String(m % 60).padStart(2, '0');
}
const clockShortOf = (t) => { const m = clockMin(t); return m === null ? null : clockShort(m); };

/* "ZZ Silas McFarrow" -> "Silas M."; a single word stays as it is; nothing -> "Customer". */
export function customerShort(name) {
  const parts = String(name || '').replace(/^zz\s+/i, '').replace(/\b(mr|mrs|ms|dr)\.?\s+/ig, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Customer';
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1].replace(/[^A-Za-z]/g, '');
  return parts[0] + (last ? ' ' + last[0].toUpperCase() + '.' : '');
}

/* The town from an address written "street, town, GA 30040". No comma, no town: the stop is said without one
   rather than with a guess (canonical.mjs addressNeedsTown is the same caution at intake). */
export function townOf(address) {
  const parts = String(address || '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const part of parts.slice(1)) {
    const t = part.replace(/\b\d{5}(?:-\d{4})?\b/g, '').replace(/\b(GA|Georgia|USA|US|United States)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
    if (/[A-Za-z]{2,}/.test(t) && !/^(apt|unit|ste|suite|lot|bldg)\b/i.test(t)) return t;
  }
  return null;
}

export function driverGroupText(f, drivers, { weather = null } = {}) {
  const { known, unknown } = loadingOrder(drivers);
  const byId = new Map(drivers.map((d) => [d.driver_id, d]));
  const places = f.stopPlaces || {};
  const refs = new Map(referralLines(f).map((r) => [String(r.order_id), r]));
  const blocks = [dayWords(f.date) + ' schedule'];
  for (const d of [...known, ...unknown]) {
    const a = f.plan.assignments.find((x) => x.driver_id === d.driver_id) || {};
    const barn = clockMin(d.barn_at) !== null ? d.barn_at : GAP;
    const lines = [d.first_name + ': at the barn ' + barn + (drivers.length > 1 && known[0] === d ? ', loads first' : '') + '.'];
    if (d.equipment) lines.push('Using ' + equipmentWords(d.equipment) + ' today.');
    const reloadAt = new Map(d.reloads.map((r) => [Number(r.segment), r]));
    let n = 0, seg = null;
    for (const s of (a.stops || [])) {
      const li = Number(s.load_index) || 1;
      if (seg !== null && li !== seg && reloadAt.has(li)) {
        const r = reloadAt.get(li);
        const when = clockShortOf(r.at_home_base ? (r.back_at || r.loading_starts) : r.loading_starts);
        lines.push('Reload at ' + (r.at_home_base ? 'the barn' : (r.load_point_name || 'the reload point')) + (when ? ' around ' + when : ''));
      }
      seg = li;
      const pl = places[String(s.order_id)] || {};
      const town = townOf(pl.address);
      const ref = refs.get(String(s.order_id));
      n += 1;
      lines.push(n + '. ' + customerShort(s.customer_name || pl.customer_name || (ref && ref.customer)) + (town ? ' (' + town + ')' : '') +
        (Number.isFinite(s.planned_arrival_min) ? ' around ' + clockShort(s.planned_arrival_min) : '') +
        (ref ? ', ' + ref.referrer + '’s referral' : ''));
    }
    const done = clockMin(d.back_at) !== null ? d.back_at : d.last_delivery_at;
    if (done) lines.push('Done about ' + done + '.');
    blocks.push(lines.join('\n'));
  }
  const notNeeded = (f.notNeeded || []).filter((x) => !byId.has(x.driver_id)).map((x) => notNeededLine(x.driver_name))
    .sort((x, y) => x.localeCompare(y));
  if (notNeeded.length) blocks.push(notNeeded.join('\n'));
  blocks.push(CREW_CLOSING);
  const body = plainText(blocks.join('\n\n'));
  const w = weather ? plainText(String(weather).trim()) : '';
  return { body, text: w ? body + '\n' + w : body, material: crewMaterial(body) };
}

/* ------------------------------------------------------------------ WHAT COUNTS AS A CHANGE (crew-text-1)
   One unit per driver, keyed by first name: his block, or his "not needed" line. A unit's MATERIAL is its words
   without the estimates (stop "around" times, "Done about"): the barn time, the stops and their order, a reload,
   HSF gear, a referral, or being not needed. The group text's fingerprint is the material, so a stop estimate
   that drifts ten minutes never re-asks Bray to text anybody (owner 10/17: changes only when something actually
   changes); a new barn time or a stop added, moved or dropped does. Read from the words themselves, so the text
   that was sent (day_packets.text) and the draft are compared the same way. */
export function isCrewText(text) {
  const t = String(text || '');
  return t.includes(CREW_CLOSING) || CREW_CLOSINGS_BEFORE.some((c) => t.includes(c));
}
export function crewUnits(text) {
  const units = new Map();
  for (const block of String(text || '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim());
    if (!lines.length || !CREW_UNIT.test(lines[0])) continue;
    if (/: not needed/.test(lines[0])) {
      for (const l of lines) { const m = CREW_UNIT.exec(l); if (m) units.set(m[1], l); }
    } else units.set(CREW_UNIT.exec(lines[0])[1], lines.join('\n'));
  }
  return units;
}
const unitMaterial = (u) => u.split('\n').filter((l) => !/^Done about /.test(l))
  .map((l) => l.replace(/ around \d{1,2}:\d{2}(?: [AP]M)?/g, '')).join('\n');
export function crewMaterial(text) {
  return [...crewUnits(text).entries()].sort((x, y) => x[0].localeCompare(y[0])).map(([, u]) => unitMaterial(u)).join('\n\n');
}

/* THE RE-OFFER SAYS ONLY WHAT CHANGED. `sentText` is the full text that was sent; `nowText` is today's draft.
   A driver whose unit changed (or who is new) gets his whole block again, so his one message is complete; a
   driver who was on the text and is not any more is told he is not needed. Unchanged drivers hear nothing.
   A sent text that is not in this shape (an older format) gets the whole current text instead. */
export function crewUpdateText(date, sentText, nowText) {
  if (!isCrewText(sentText)) return nowText;
  const before = crewUnits(sentText), now = crewUnits(nowText);
  const out = [];
  let routed = false;
  for (const [name, u] of now) {
    if (before.has(name) && unitMaterial(before.get(name)) === unitMaterial(u)) continue;
    out.push(u);
    if (!/: not needed/.test(u)) routed = true;
  }
  for (const name of before.keys()) if (!now.has(name)) out.push(name + ': not needed this time, thanks!');
  if (!out.length) return nowText;
  return plainText(['Update for ' + dayWords(date) + ', only what changed', ...out, ...(routed ? [CREW_CLOSING] : [])].join('\n\n'));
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
  lines.push('Drivers load, count, strap and run the app themselves, and bring their own wheelbarrow, strap and blower or broom' +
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
    add(a.told_barn_at !== undefined ? a.told_barn_at : (a.starts_at_barn ? toldClockFromPlan(a.starts_at_barn) : null), who, 'at the barn');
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
    /* The crew text's fingerprint is its MATERIAL (crewMaterial): estimates drifting never make it stale. */
    DRIVER_GROUP: { kind: 'DRIVER_GROUP', words: KIND_WORDS.DRIVER_GROUP, text: group.text, fingerprint: fingerprintOf(group.material),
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
  const driverIds = plan ? plan.assignments.map((a) => a.driver_id) : [];
  const marks = driverIds.map(() => '?').join(',');
  const stopIds = plan ? [...new Set(plan.assignments.flatMap((a) => (a.stops || []).map((s) => s.order_id)).filter(Boolean))] : [];
  const refMarks = stopIds.map(() => '?').join(',');
  const rows = (p) => p.then((r) => (r && r.results) || []).catch(() => []);
  const none = Promise.resolve([]);
  /* EVERY QUESTION ABOUT THE SENT DAY, ASKED AT ONCE (today-speed-2): the repair check, the phones, the hours, the gear,
     who left, the trucks, the equipment, the referrals, the stops' places, who said yes and the weather do not depend on
     each other; asked in turn they were a dozen round trips on every TODAY with a sent day. Same answers, same shape. */
  const genP = env ? currentDriverGeneration(env, requestUrl, now).catch(() => null) : Promise.resolve(null);
  const [repair, phones, availability, gearRows, departedRows, truckMap, equipment, referrals, placeRows, yesRows, weatherRow] = await Promise.all([
    plan ? repairSignals(db, date, plan) : Promise.resolve({ needed: false, reasons: [] }),
    plan ? genP.then((gen) => phoneReadinessForDay(db, { date, now, currentGeneration: gen })).catch(() => []) : none,
    driverIds.length ? rows(db.prepare(
      `SELECT driver_id, response, requested_start, estimated_end, end_is_hard, end_basis, commit_offer_id, alt_status
         FROM driver_availability WHERE delivery_date = ? AND driver_id IN (${marks})`).bind(date, ...driverIds).all()) : none,
    driverIds.length ? rows(db.prepare(
      `SELECT driver_id, item_key, state, confirmed_at FROM driver_readiness
        WHERE delivery_date = ? AND driver_id IN (${marks}) AND item_key IN ('STRAPS', 'WHEELBARROW', 'BLOWER_BROOM')
          AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`).bind(date, ...driverIds).all()) : none,
    driverIds.length ? rows(db.prepare(
      `SELECT driver_id FROM route_departures WHERE delivery_date = ? AND driver_id IN (${marks})`).bind(date, ...driverIds).all()) : none,
    trucksByDriver(db, { date }).catch(() => new Map()),
    driverIds.length ? rows(db.prepare(
      `SELECT driver_id, hsf_wheelbarrow, hsf_strap, note FROM day_packet_equipment WHERE delivery_date = ? AND driver_id IN (${marks})`
    ).bind(date, ...driverIds).all()) : none,
    /* The sent plan's orders that a driver referred (orders.preferred_driver_id is the order sheet's "Referred by"). */
    stopIds.length ? rows(db.prepare(
      `SELECT o.id AS order_id, o.customer_name, o.preferred_driver_id AS driver_id, d.display_name AS driver_name
         FROM orders o JOIN drivers d ON d.id = o.preferred_driver_id
        WHERE o.id IN (${refMarks}) AND o.preferred_driver_id IS NOT NULL`).bind(...stopIds).all()) : none,
    /* The crew text names each stop by the customer's first name, last initial and town (crew-text-1). */
    stopIds.length ? rows(db.prepare(
      `SELECT id AS order_id, customer_name, address FROM orders WHERE id IN (${refMarks})`).bind(...stopIds).all()) : none,
    /* Everyone who said YES for the day and has no route on it is answered in the same text (owner 10/17). YES is
       availability-state's CAN_DRIVE (isCanDrive), never a string read here; an inactive driver is not on the crew. */
    plan ? rows(db.prepare(
      `SELECT a.driver_id, a.response, d.display_name AS driver_name FROM driver_availability a JOIN drivers d ON d.id = a.driver_id
        WHERE a.delivery_date = ? AND COALESCE(d.active, 1) = 1`).bind(date).all()) : none,
    db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind(WEATHER_KEY(date)).first().catch(() => null)
  ]);
  /* "In my truck right now" said on an earlier day is not said (release-c gear, readiness.mjs). */
  const gear = gearRows.map((g) => (isStaleToday(g.item_key, g.state, g.confirmed_at, now) ? { ...g, state: 'PENDING' } : g));
  const departed = new Set(departedRows.map((r) => r.driver_id));
  const trucks = {};
  for (const id of driverIds) {
    const t = truckMap.get(id) || null;
    trucks[id] = { id: t ? t.id : null, capacity: t ? planningCapacityOf(t) : null };
  }
  const stopPlaces = Object.fromEntries(placeRows.map((r) => [String(r.order_id), { customer_name: r.customer_name || null, address: r.address || null }]));
  const notNeeded = yesRows.filter((r) => isCanDrive(r) && !driverIds.includes(r.driver_id))
    .map((r) => ({ driver_id: r.driver_id, driver_name: r.driver_name }));
  let weather = null;
  try { const v = weatherRow ? JSON.parse(weatherRow.value_json) : null; weather = v && typeof v.line === 'string' && v.line.trim() ? v.line.trim() : null; } catch { weather = null; }
  return { date, plan, repair, phones, availability, gear, departed, trucks, equipment, referrals, weather, stopPlaces, notNeeded,
    isToday: date === businessToday(now) };
}
