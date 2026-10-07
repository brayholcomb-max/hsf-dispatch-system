/* THE OWNER'S CREW FOR A DAY, AND WHEN HE IS OUT OF THE BARN (SAT-CREW, 2026-09-29).
 *
 * THE FLAW THIS FIXES. The planner treated the fewest drivers it needed as the most it would use. With
 * three drivers committed (driver_availability YES) and a cheapest plan needing two, the third got no work
 * and simply disappeared from the day — even when the owner wanted him there to finish earlier.
 *
 * THE DAY'S PLANNING INTENT, stored in `operator_settings` under `crew_intent:<date>` (no migration):
 *
 *   mode          DEFAULT   today's behaviour: the cheapest plan, which may leave a committed driver home.
 *                 USE_ALL   every committed (YES) driver is selected and the plan gives each of them work.
 *   include[]     committed drivers the owner selects one by one (DEFAULT mode).
 *   exclude[]     committed drivers the owner leaves out of the solve.
 *   owner_out_by  HH:MM — the owner's barn work (every load and reload, loading time included) should be
 *                 finished by then. Drivers may keep delivering after it.
 *   all_done_by   HH:MM — optional: every delivery finished by then. Reported, never enforced.
 *   starts_from   HH:MM — PLAN FROM NOW (Q3 S6): on the day itself, nobody's route starts before this.
 *                 Set by the past-time guard's fix when a same-day plan still has times already behind
 *                 it; a driver's own later start still wins. Never changes what a driver said.
 *
 * HOW IT REACHES THE PLANNER. applyCrewIntent() runs inside loadInputs(), so every planner caller — the
 * plan screen, APPROVE & SEND's preflight, the barn-start REVIEW REPAIR, the pins preview, the staffing
 * answer — plans the same crew without knowing about it: an excluded driver is removed from the solve, and
 * a selected one is marked `owner_required` on his availability row, which buildOptInput() turns into
 * OptDriver.ownerRequired (priced to be used, then given the cheapest feasible delivery, or named with a
 * reason). OWNER OUT BY is handed to buildOptInput() as `ownerOutBy` by the callers that build the day.
 *
 * WHAT IT NEVER DOES. It never adds a driver who has not said YES (an include of an uncommitted driver is
 * reported, not planned), never drops a customer to give a driver work or to get the owner out earlier
 * (both are priced below the $400 serve-everyone floor), never moves finished or started work (the repair
 * engine carries that through untouched), and never overrides a pin: a driver with deliveries pinned to him
 * cannot be excluded.
 */
import { nowIso } from './db.mjs';

export const CREW_MODES = ['DEFAULT', 'USE_ALL'];
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const key = (date) => 'crew_intent:' + date;

export const DEFAULT_INTENT = Object.freeze({ mode: 'DEFAULT', include: [], exclude: [], owner_out_by: null, all_done_by: null, starts_from: null });

const mins = (t) => { const m = TIME_RE.exec(String(t || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = (t) => { const m = TIME_RE.exec(String(t || '').trim()); return m ? String(Number(m[1])).padStart(2, '0') + ':' + m[2] : null; };
export const clock = (n) => {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  const m = ((Math.round(Number(n)) % 1440) + 1440) % 1440, h = Math.floor(m / 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
const uniq = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map(String).filter(Boolean))].sort();

/* One shape, whatever was stored or posted. Unknown fields are dropped; a bad time is refused by the writer. */
export function normalizeIntent(v) {
  const x = v && typeof v === 'object' ? v : {};
  const mode = CREW_MODES.includes(String(x.mode || '').toUpperCase()) ? String(x.mode).toUpperCase() : 'DEFAULT';
  const exclude = uniq(x.exclude);
  return { mode, include: uniq(x.include).filter((id) => !exclude.includes(id)), exclude,
    owner_out_by: hhmm(x.owner_out_by), all_done_by: hhmm(x.all_done_by), starts_from: hhmm(x.starts_from) };
}
export const isDefaultIntent = (i) => { const n = normalizeIntent(i);
  return n.mode === 'DEFAULT' && !n.include.length && !n.exclude.length && !n.owner_out_by && !n.all_done_by && !n.starts_from; };

export async function readCrewIntent(db, date) {
  const row = await db.prepare(`SELECT value_json, updated_at, updated_by FROM operator_settings WHERE key = ?`)
    .bind(key(date)).first().catch(() => null);
  if (!row) return { ...DEFAULT_INTENT, stored: false };
  let v = null; try { v = JSON.parse(row.value_json); } catch { v = null; }
  return { ...normalizeIntent(v), stored: true, updated_at: row.updated_at || null, updated_by: row.updated_by || null };
}

/* Checks a proposed intent against the day. Returns { ok, problems[] }; problems name the driver. */
export async function validateIntent(db, date, intent) {
  const problems = [];
  const n = normalizeIntent(intent);
  for (const f of ['owner_out_by', 'all_done_by', 'starts_from']) {
    const raw = intent && intent[f];
    if (raw !== undefined && raw !== null && raw !== '' && !hhmm(raw)) {
      problems.push({ kind: 'BAD_TIME', field: f, what: f === 'owner_out_by' ? 'OWNER OUT BY must be a time like 10:15.'
        : (f === 'starts_from' ? 'PLAN FROM must be a time like 10:45.' : 'ALL DELIVERIES DONE BY must be a time like 15:30.') });
    }
  }
  if (n.exclude.length) {
    const { results: pins = [] } = await db.prepare(
      `SELECT p.target_driver_id AS driver_id, COUNT(*) AS n FROM route_order_pins p
        WHERE p.delivery_date = ? AND p.removed_at IS NULL AND p.target_driver_id IS NOT NULL
        GROUP BY p.target_driver_id`).bind(date).all().catch(() => ({ results: [] }));
    const names = await driverNames(db);
    for (const p of pins) {
      if (!n.exclude.includes(String(p.driver_id))) continue;
      const who = names.get(String(p.driver_id)) || 'This driver';
      problems.push({ kind: 'PINNED_WORK', driver_id: p.driver_id,
        what: who + ' has ' + p.n + (Number(p.n) === 1 ? ' delivery' : ' deliveries') + ' pinned to him. Unpin ' +
          (Number(p.n) === 1 ? 'it' : 'them') + ' before leaving him out.' });
    }
  }
  return { ok: !problems.length, problems, intent: n };
}

export async function writeCrewIntent(db, date, intent, actor) {
  const n = normalizeIntent(intent);
  if (isDefaultIntent(n)) {
    await db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind(key(date)).run();
    return { ...DEFAULT_INTENT, stored: false };
  }
  const at = nowIso();
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`).bind(key(date), JSON.stringify(n), at, actor || null).run();
  return { ...n, stored: true, updated_at: at, updated_by: actor || null };
}

async function driverNames(db) {
  const { results = [] } = await db.prepare(`SELECT id, display_name FROM drivers`).all().catch(() => ({ results: [] }));
  return new Map(results.map((d) => [String(d.id), d.display_name]));
}

/* APPLIED INSIDE loadInputs(). Pure over the loaded rows plus the stored intent and the day's live
   driver pins; it mutates `inputs` (planDrivers, availability) and returns what it did. */
export function applyCrewIntent(inputs, intent, { pinnedDriverIds = [], plannability = null } = {}) {
  const n = normalizeIntent(intent);
  const pinned = new Set((pinnedDriverIds || []).map(String));
  const committed = (inputs.planDrivers || []).map((d) => String(d.id));
  const refused = [];
  const excluded = n.exclude.filter((id) => {
    if (!committed.includes(id)) return false;
    if (pinned.has(id)) { refused.push({ driver_id: id, kind: 'PINNED_WORK' }); return false; }
    return true;
  });
  const notCommitted = n.include.filter((id) => !committed.includes(id));
  const selected = n.mode === 'USE_ALL' ? committed.filter((id) => !excluded.includes(id))
    : n.include.filter((id) => committed.includes(id) && !excluded.includes(id));
  if (excluded.length) {
    inputs.planDrivers = inputs.planDrivers.filter((d) => !excluded.includes(String(d.id)));
    inputs.availability = inputs.availability.filter((a) => !excluded.includes(String(a.driver_id)));
  }
  inputs.availability = inputs.availability.map((a) => (selected.includes(String(a.driver_id))
    ? { ...a, owner_required: 1 } : a));
  /* PLAN FROM NOW (Q3 S6): nobody starts before `starts_from`. In memory only, on the rows the
     planner reads; the driver's own answer on file is untouched, and a later start of his still wins. */
  if (n.starts_from) {
    const floor = mins(n.starts_from);
    inputs.availability = inputs.availability.map((a) => {
      const own = mins(a.requested_start);
      return own !== null && own >= floor ? a : { ...a, requested_start: n.starts_from };
    });
  }
  /* WHO THE SOLVER WILL NOT SEE, AND WHY (operator-p0-operability-1): a selected driver the adapter
     is about to drop, with the one data state behind it. Selection itself is untouched: the owner
     chose him, and the report says why that choice cannot be honoured today. */
  const plan = new Map((Array.isArray(plannability) ? plannability : (inputs.plannability || []))
    .map((x) => [String(x.driver_id), x]));
  /* Over every COMMITTED driver, not only the selected: in DEFAULT mode nobody is selected, and a
     committed driver the solver never saw still deserves his reason rather than a bare "no work". */
  const unusable = committed.filter((id) => !excluded.includes(id) && plan.has(id) && plan.get(id).plannable === false)
    .map((id) => ({ driver_id: id, kind: plan.get(id).kind, truck_id: plan.get(id).truck_id || null,
      evidence: plan.get(id).evidence || null, conflict: plan.get(id).conflict || null, selected: selected.includes(id) }));
  const usableSelected = selected.filter((id) => !unusable.some((u) => u.driver_id === id));
  /* THE REST OF THE ROSTER, NOT COMMITTED (operator-p0-operability-1): every active driver who drives
     and has not said YES, with the answer on file, so "use all committed" can say who it does not
     include and why. Training is read nowhere here: a trained driver who has not said YES is not
     committed, and marking him trained never changes that. */
  const answers = new Map((inputs.availAll || []).map((a) => [String(a.driver_id), a]));
  const notCommittedRoster = (inputs.drivers || [])
    .filter((d) => d.role === null || d.role === undefined || d.role === 'DRIVER' || d.role === 'BOTH')
    .map((d) => String(d.id)).filter((id) => !committed.includes(id))
    .map((id) => { const a = answers.get(id); return { driver_id: id,
      response: a && a.response ? String(a.response).toUpperCase() : 'NOT_ASKED',
      alt_status: (a && a.alt_status) || null }; });
  inputs.crew = { intent: n, updated_at: (intent && intent.updated_at) || null, committed, selected, excluded,
    not_committed: notCommitted, refused_exclusions: refused,
    unusable, usable_selected: usableSelected, not_committed_roster: notCommittedRoster };
  return inputs.crew;
}

/* The one sentence per state a committed driver can be in and still get no work. Each names the driver
   and the repair, in the owner's words; none of them is "no truck size". */
export function unusableWords(kind, name) {
  const who = String(name || 'This driver');
  switch (kind) {
    case 'TRUCK_CAPACITY_UNKNOWN':
      return who + ' cannot be used: TRUCK CAPACITY UNKNOWN. His truck is on file with no capacity HSF may plan on. ' +
        'Record it (MORE → Drivers & trucks → EDIT TRUCK).';
    case 'NO_TRUCK':
      return who + ' cannot be used: NO TRUCK ON FILE. Add his truck (MORE → Drivers & trucks → ADD TRUCK).';
    case 'TRUCK_NOT_CHOSEN':
      return who + ' cannot be used: TRUCK NOT CHOSEN. He has more than one truck and nobody has said which is coming.';
    case 'TRUCK_CAPACITY_NO_NUMBER':
      return who + ' cannot be used: his truck’s capacity evidence has no usable number. Record it (MORE → Drivers & trucks → EDIT TRUCK).';
    case 'TRUCK_EVIDENCE_CONFLICT':
      return who + ' cannot be used: TWO REAL LOADS DISAGREE about his truck (one fit, a smaller one did not). ' +
        'Check the two loads; nothing is planned on a number invented from a contradiction.';
    default:
      return who + ' cannot be used: ' + String(kind || 'NOT PLANNABLE').replace(/_/g, ' ') + '.';
  }
}
const answerWords = (r, alt) => {
  const v = String(r || 'NOT_ASKED').toUpperCase();
  if (v === 'YES') return alt === 'PROPOSED' ? 'yes, hours proposed' : 'yes';
  if (v === 'PENDING') return 'asked, no reply';
  if (v === 'NO') return 'said no';
  if (v === 'UNSURE' || v === 'MAYBE') return 'not sure';
  return 'not asked';
};

/* The live driver pins for a day: a driver Lyle has pinned deliveries to cannot be excluded. */
export async function pinnedDriverIds(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT DISTINCT target_driver_id AS id FROM route_order_pins
      WHERE delivery_date = ? AND removed_at IS NULL AND target_driver_id IS NOT NULL`).bind(date).all()
    .catch(() => ({ results: [] }));
  return results.map((r) => String(r.id));
}

/* WHY A LOAD ENDS AFTER OWNER OUT BY, from the plan's own numbers. Named in the owner's terms. */
function lateLoadReason(ll, plan, inputs) {
  const a = (plan.assignments || []).find((x) => x.driver_id === ll.driver_id) || null;
  const first = String(ll.driver_name || 'A driver');
  const seg = a && (a.load_segments || [])[ll.load_index - 1];
  const cap = a ? Number(a.capacity_juniors) : null;
  const total = a ? Number(a.total_junior_equivalents) : null;
  if (ll.is_reload && a && Number.isFinite(cap) && Number.isFinite(total) && total > cap + 1e-9) {
    return { kind: 'TRUCK_CAPACITY', says: first + ' carries ' + total.toFixed(2) + ' Juniors on a ' + cap.toFixed(2) +
      ' truck, so load ' + ll.load_index + ' is a reload that finishes loading at ' + ll.loading_ends + '.' };
  }
  if (seg && Number(seg.barn_wait_minutes) > 0) {
    return { kind: 'BARN_LOADING', says: first + ' waits ' + seg.barn_wait_minutes + ' min for a loading position; load ' +
      ll.load_index + ' finishes loading at ' + ll.loading_ends + '.' };
  }
  const av = (inputs.availability || []).find((x) => String(x.driver_id) === String(ll.driver_id));
  const start = av && mins(av.requested_start);
  if (ll.load_index === 1 && start !== null && start + 20 > (ll.loading_ends_min - ll.minutes_late)) {
    return { kind: 'DRIVER_AVAILABILITY', says: first + ' cannot start before ' + clock(start) + ', so his first load finishes at ' +
      ll.loading_ends + '.' };
  }
  const late = seg ? (seg.orders || []).map((o) => o.order_id) : [];
  const stops = a ? (a.stops || []).filter((s) => late.includes(s.order_id)) : [];
  const window = stops.find((s) => (s.commitment_intervals || []).length &&
    Math.min(...s.commitment_intervals.map((iv) => iv.start)) > (ll.loading_ends_min - ll.minutes_late));
  if (window) {
    return { kind: 'CUSTOMER_WINDOW', says: (window.customer_name || 'A customer') + ' cannot be served before ' +
      clock(Math.min(...window.commitment_intervals.map((iv) => iv.start))) + ', so that wood leaves the barn late.' };
  }
  return { kind: 'NO_PLAN_WITHOUT_IT', says: 'HSF found no plan that keeps every promise with ' + first + '’s load ' +
    ll.load_index + ' finished by the deadline.' };
}

const lastDelivery = (plan) => {
  let last = null;
  for (const a of (plan && plan.assignments) || []) for (const s of a.stops || []) {
    const d = Number(s.planned_departure_min);
    if (Number.isFinite(d) && (last === null || d > last)) last = d;
  }
  return last;
};
const usedIds = (plan) => ((plan && plan.assignments) || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id);

/* THE REPORT THE PLAN SCREEN SHOWS. `plan` is the plan built with the owner's crew; `minimum` the
   cheapest plan (today's behaviour) when the intent asked for something different, or null. */
export function crewReport({ inputs, plan, minimum = null, allDrivers = null }) {
  const crew = inputs.crew || { intent: { ...DEFAULT_INTENT }, committed: [], selected: [], excluded: [], not_committed: [], refused_exclusions: [] };
  const names = new Map((allDrivers || inputs.drivers || []).map((d) => [String(d.id), d.display_name]));
  const nameOf = (id) => names.get(String(id)) || null;
  const own = plan ? (plan.owner || {}) : {};
  const used = new Set(usedIds(plan));
  const idleBy = new Map((own.idle || []).map((x) => [String(x.driver_id), x]));
  const plannable = new Set(((plan && plan.owner && plan.owner.required) || []).map(String));
  const idle = [];
  const unusableBy = new Map((crew.unusable || []).map((u) => [String(u.driver_id), u]));
  for (const id of crew.selected) {
    if (used.has(id)) continue;
    /* THE DRIVER THE SOLVER NEVER SAW comes first (operator-p0-operability-1): his reason is a data
       state, named, not an inference from what the plan left out. */
    const u = unusableBy.get(id);
    if (u) {
      idle.push({ driver_id: id, driver_name: nameOf(id), reason: u.kind, blocker: true, truck_id: u.truck_id || null,
        says: unusableWords(u.kind, nameOf(id)) });
      continue;
    }
    const x = idleBy.get(id);
    if (x) { idle.push(x); continue; }
    if (plan && !plan.owner) {
      idle.push({ driver_id: id, driver_name: nameOf(id), reason: 'NOT_ON_SENT_ROUTES',
        says: String(nameOf(id) || 'This driver') + ' is selected but has no deliveries on the routes that were sent. REVIEW REPAIR gives him work.' });
      continue;
    }
    if (!plannable.has(id)) {
      idle.push({ driver_id: id, driver_name: nameOf(id), reason: 'NO_TRUCK_SIZE',
        says: String(nameOf(id) || 'This driver') + ' has no work: HSF has no truck size it can plan him with. Enter his truck (MORE → Drivers & trucks).' });
    }
  }
  /* Committed but not selected (DEFAULT mode, or a one-by-one include that left him to HSF): a driver
     the solver cannot see is still named, so his row never reads a bare "no work". */
  for (const u of crew.unusable || []) {
    const id = String(u.driver_id);
    if (crew.selected.includes(id) || used.has(id) || idle.some((x) => String(x.driver_id) === id)) continue;
    idle.push({ driver_id: id, driver_name: nameOf(id), reason: u.kind, blocker: true, truck_id: u.truck_id || null,
      says: unusableWords(u.kind, nameOf(id)) });
  }
  for (const id of crew.not_committed) {
    idle.push({ driver_id: id, driver_name: nameOf(id), reason: 'NOT_COMMITTED',
      says: String(nameOf(id) || 'This driver') + ' has not said YES for this day, so he is not planned. Record his YES first.' });
  }
  for (const r of crew.refused_exclusions) {
    idle.push({ driver_id: r.driver_id, driver_name: nameOf(r.driver_id), reason: 'PINNED_WORK', kept: true,
      says: String(nameOf(r.driver_id) || 'This driver') + ' stays on the day: deliveries are pinned to him.' });
  }

  const byMin = mins(crew.intent.owner_out_by);
  const doneBy = mins(crew.intent.all_done_by);
  const lateLoads = (own.late_loads || []).map((ll) => ({ ...ll, ...lateLoadReason(ll, plan, inputs) }));
  const lastDone = lastDelivery(plan);

  /* What the plan cannot know yet, and so what the owner-out time might be wrong about. */
  const unresolved = [];
  for (const o of inputs.orders || []) {
    const items = o.items || [];
    if (items.some((i) => String(i.package || '').toUpperCase() === 'CUSTOM' && !(Number(i.custom_pieces) > 0))) {
      unresolved.push({ kind: 'CUSTOM_QUANTITY', order_id: o.id, says: (o.customer_name || 'A customer') +
        '’s custom order has no piece count, so its load (and the time to load it) is a guess.' });
    }
    if (['AWAITING_DISTANCE_FEE_APPROVAL', 'MANUAL_QUOTE_REQUIRED', 'NEEDS_REVIEW'].includes(String(o.distance_state || '').toUpperCase()) ||
        ['NOT_FOUND', 'AMBIGUOUS'].includes(String(o.geocode_status || '').toUpperCase())) {
      unresolved.push({ kind: 'DISTANCE', order_id: o.id, says: (o.customer_name || 'A customer') +
        '’s distance is not settled, so the drive time there is an estimate.' });
    }
  }

  const summary = (p) => p ? {
    drivers_used: usedIds(p).length, driver_ids: usedIds(p),
    labor_cents: p.objective ? p.objective.labor_cents : null,
    paid_minutes: p.objective ? p.objective.paid_minutes : null,
    reloads: p.objective ? p.objective.reloads : null,
    keeps_every_promise: !!(p.objective && p.objective.feasible),
    owner_out_at: (p.owner || {}).out_at || null, owner_out_min: (p.owner || {}).out_min ?? null,
    late_loads: ((p.owner || {}).late_loads || []).length,
    all_done_min: lastDelivery(p), all_done_at: clock(lastDelivery(p))
  } : null;
  const sel = summary(plan);
  const min = minimum ? summary(minimum) : sel;
  let comparison = null;
  if (minimum && sel && min) {
    const extra = (Number.isFinite(sel.labor_cents) && Number.isFinite(min.labor_cents)) ? sel.labor_cents - min.labor_cents : null;
    const doneEarlier = (Number.isFinite(sel.all_done_min) && Number.isFinite(min.all_done_min)) ? min.all_done_min - sel.all_done_min : null;
    const outEarlier = (Number.isFinite(sel.owner_out_min) && Number.isFinite(min.owner_out_min)) ? min.owner_out_min - sel.owner_out_min : null;
    const dn = sel.drivers_used - min.drivers_used;
    const parts = [];
    if (doneEarlier !== null) parts.push(doneEarlier > 0 ? 'finishes about ' + doneEarlier + ' min earlier'
      : (doneEarlier < 0 ? 'finishes about ' + (-doneEarlier) + ' min later' : 'finishes at the same time'));
    if (byMin !== null && outEarlier !== null && outEarlier !== 0) parts.push('gets you out of the barn ' + Math.abs(outEarlier) + ' min ' + (outEarlier > 0 ? 'earlier' : 'later'));
    if (extra !== null) parts.push(extra > 0 ? 'costs about $' + (extra / 100).toFixed(2) + ' more in driver pay'
      : (extra < 0 ? 'costs about $' + (-extra / 100).toFixed(2) + ' less' : 'costs the same'));
    comparison = { minimum: min, selected: sel, extra_cents: extra, done_earlier_minutes: doneEarlier,
      owner_out_earlier_minutes: outEarlier,
      says: dn > 0 ? (dn === 1 ? 'The extra driver ' : 'The ' + dn + ' extra drivers ') + parts.join(' and ') + '.'
        : (dn < 0 ? 'Your crew ' + parts.join(' and ') + '.' : (parts.length ? 'Your choice ' + parts.join(' and ') + '.' : null)) };
  }
  /* THE HEADLINE (operator-p0-operability-1): what the plan actually does with the owner's crew, in
     one sentence that is true whether or not the control is open. It never says "all committed"
     while the plan uses fewer. */
  const committedUsed = crew.committed.filter((id) => used.has(id));
  const notUsed = crew.selected.filter((id) => !used.has(id));
  const reasonOf = (id) => { const x = idle.find((y) => String(y.driver_id) === String(id)); return x ? x.says : null; };
  const mode = crew.intent.mode;
  const nCommitted = crew.committed.length;
  let headline, headlineShort;
  const nExcluded = crew.excluded.length;
  const leftOut = nExcluded ? ' ' + nExcluded + ' left out by you.' : '';
  if (mode === 'USE_ALL') {
    if (!notUsed.length && nCommitted && committedUsed.length === nCommitted) {
      headline = 'Using all ' + nCommitted + ' committed driver' + (nCommitted === 1 ? '' : 's') + '.';
      headlineShort = 'USING ALL ' + nCommitted + ' COMMITTED';
    } else if (!notUsed.length && nCommitted) {
      /* Every selected driver is used, but the owner left somebody out: never "all committed". */
      headline = 'Using ' + committedUsed.length + ' of ' + nCommitted + ' committed drivers.' + leftOut;
      headlineShort = 'USING ' + committedUsed.length + ' OF ' + nCommitted + ' COMMITTED · ' + nExcluded + ' LEFT OUT';
    } else {
      headline = 'Using ' + committedUsed.length + ' of ' + nCommitted + ' committed drivers. ' +
        notUsed.map((id) => reasonOf(id) || (String(nameOf(id) || 'A driver') + ' has no work.')).join(' ') + leftOut;
      headlineShort = 'USING ' + committedUsed.length + ' OF ' + nCommitted + ' COMMITTED · ' + notUsed.length + ' CANNOT BE USED' +
        (nExcluded ? ' · ' + nExcluded + ' LEFT OUT' : '');
    }
  } else if (crew.selected.length) {
    headline = 'Using ' + committedUsed.length + ' of ' + nCommitted + ' committed drivers (' + crew.selected.length + ' selected).' +
      (notUsed.length ? ' ' + notUsed.map((id) => reasonOf(id) || (String(nameOf(id) || 'A driver') + ' has no work.')).join(' ') : '');
    headlineShort = 'USING ' + committedUsed.length + ' OF ' + nCommitted + ' COMMITTED' + (notUsed.length ? ' · ' + notUsed.length + ' CANNOT BE USED' : '');
  } else {
    const blocked = idle.filter((x) => x.blocker && !used.has(String(x.driver_id)));
    headline = 'HSF decides the crew: ' + committedUsed.length + ' of ' + nCommitted + ' committed driver' + (nCommitted === 1 ? '' : 's') + ' used.' +
      (blocked.length ? ' ' + blocked.map((x) => x.says).join(' ') : '');
    headlineShort = 'USING ' + committedUsed.length + ' OF ' + nCommitted + ' COMMITTED' + (blocked.length ? ' · ' + blocked.length + ' CANNOT BE USED' : '');
  }
  const notCommittedRoster = (crew.not_committed_roster || []).map((x) => ({
    driver_id: x.driver_id, name: nameOf(x.driver_id), response: x.response,
    says: String(nameOf(x.driver_id) || 'A driver') + ' is not committed for this day (' + answerWords(x.response, x.alt_status) +
      '), so USE ALL COMMITTED does not plan him. Record his YES first.' }));

  const warnings = [];
  if (lateLoads.length) warnings.push('OWNER OUT BY ' + clock(byMin) + ' is not met: ' + lateLoads.map((l) => l.says).join(' '));
  if (doneBy !== null && lastDone !== null && lastDone > doneBy) {
    warnings.push('ALL DELIVERIES DONE BY ' + clock(doneBy) + ' is not met: the last delivery finishes about ' + clock(lastDone) + '.');
  }
  for (const x of idle) warnings.push(x.says);

  return {
    intent: crew.intent,
    committed: crew.committed.map((id) => ({ driver_id: id, name: nameOf(id), selected: crew.selected.includes(id),
      excluded: crew.excluded.includes(id), has_work: used.has(id) })),
    excluded: crew.excluded.map((id) => ({ driver_id: id, name: nameOf(id) })),
    minimum_needed: min ? min.drivers_used : 0,
    owner_selected: crew.intent.mode === 'USE_ALL' || crew.selected.length ? crew.selected.length : null,
    drivers_used: sel ? sel.drivers_used : 0,
    /* operator-p0-operability-1: the truth in one line, and the pieces it is made of. */
    headline, headline_short: headlineShort,
    committed_used: committedUsed.length,
    all_committed_used: nCommitted > 0 && committedUsed.length === nCommitted,
    unusable: (crew.unusable || []).map((u) => ({ ...u, driver_name: nameOf(u.driver_id), says: unusableWords(u.kind, nameOf(u.driver_id)) })),
    usable_selected: (crew.usable_selected || []).slice(),
    not_committed_roster: notCommittedRoster,
    idle,
    owner_out: { by: crew.intent.owner_out_by, by_at: clock(byMin), projected_at: own.out_at || null,
      projected_min: own.out_min ?? null, met: byMin === null ? null : !lateLoads.length,
      late_loads: lateLoads, priced_in_plan: !!own.out_by_priced, unresolved },
    all_done: { by: crew.intent.all_done_by, by_at: clock(doneBy), projected_at: clock(lastDone), projected_min: lastDone,
      met: doneBy === null || lastDone === null ? null : lastDone <= doneBy },
    comparison,
    moved_for_crew: own.moved_for_crew || [],
    warnings,
    how: 'OWNER OUT BY is when the last load or reload finishes loading. HSF prefers plans with no loading after it, then the lowest driver pay, and never breaks a customer promise, a truck, a driver’s hours or a pin for it.'
  };
}
