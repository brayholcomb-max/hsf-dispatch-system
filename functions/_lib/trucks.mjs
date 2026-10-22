/* THE ONE TRUCK AND CAPACITY CONTRACT (5.0H.12, Gate 1).

   Before this file there were five answers to "how much can this driver
   carry", and they disagreed (finding B):

     * optimizer/adapter.mjs      → Number(truck.capacity_juniors), and **1**
                                    for a driver with no truck at all
     * eligibility.mjs            → ready if capacity_source is MEASURED,
                                    OBSERVED or ESTIMATED
     * plan.js missingInputs()    → guessed unless capacity_source is OBSERVED
     * day-commit.mjs input hash  → capacity_juniors + capacity_source only
     * route approval             → did not look at capacity at all

   So a driver with no truck was simultaneously "blocked" on the day-blockers
   list and "1 Junior of capacity" in the plan the Operator was about to
   approve. That is not a rounding difference; it is the app telling the owner
   two contradictory things about whether Saturday can happen.

   THE RULE, in one place:

     capacity_evidence is the ONLY operational field.
       UNKNOWN    → there is no capacity. Not 1, not 0-as-a-number-to-plan-with,
                    not a guess from bed dimensions. Unknown.
       ESTIMATED  → a person wrote down a number and the assumption behind it.
       OBSERVED   → a person wrote down what actually fit.

   truck_type, truck_size, bed dimensions, stacking and cover exist so a human
   can understand the truck. They NEVER manufacture a capacity: a ONE_TON with
   no measurement is exactly as unknown as a truck with no description at all.
   Firewood is stacked 90–95% of the time, which is a fact about the work, not
   a coefficient to multiply a bed volume by. */

import { newId, nowIso, auditStatement } from './db.mjs';
import { modelFromMeasuredBed, CAPACITY_MODEL_REV } from './capacity-model.mjs';

/* WHAT WE KNOW, AND HOW WELL WE KNOW IT.

   ESTIMATED is kept as the stored value for an owner's own estimate — every row
   written before 5.0H.37 uses it and rewriting history to rename a label would
   be a worse trade than carrying one alias. OWNER_ESTIMATE is its name in the
   language of this pass; MODEL_ESTIMATE is new and means arithmetic from
   verified geometry. Neither is OBSERVED, and neither may ever become OBSERVED
   without a real load. */
export const EVIDENCE = ['UNKNOWN', 'MODEL_ESTIMATE', 'ESTIMATED', 'OBSERVED'];
export const OWNER_ESTIMATE = 'ESTIMATED';
export const TRUCK_TYPES = ['PICKUP', 'TRAILER', 'DUMP', 'FLATBED', 'OTHER'];
export const TRUCK_SIZES = ['HALF_TON', 'THREE_QUARTER', 'ONE_TON', 'UNKNOWN'];
export const STACKING = ['LOOSE', 'STACKED', 'RACKED'];
export const COVER = ['NONE', 'TARP', 'CAGE'];

/* Bounds that only reject the impossible. A bed is not 4 inches long and not
   40 feet long; anything in between is the driver's business. */
const DIM_BOUNDS = { bed_length_in: [24, 300], bed_width_in: [24, 120], side_height_in: [2, 96] };

/* THE ONLY READER OF CAPACITY. Returns a number or null — never a default.

   Callers must handle null as "this driver cannot be planned or approved
   yet". Returning 0 would be worse than null, because 0 is a number and
   arithmetic will happily carry it into a plan. */
export function capacityOf(truck) {
  const r = capacityDetail(truck);
  return r.planning_je;
}

/* THE WHOLE ANSWER, FOR THE THINGS THAT NEED TO EXPLAIN IT.

   capacityOf() stays the one number the planner uses. This returns the same
   number plus where it came from, so a screen can say WHY a truck is planned at
   1.45 without a second function inventing its own opinion of the same truck.

   Resolution order, and the reasoning for each step:

     base      an owner's own estimate outranks the model, because a person who
               has actually loaded the truck knows more than arithmetic does.
               Otherwise the model estimate, if one has been computed.

     lower     a real load that FIT proves the truck holds at least that much.
               It can only raise the number. A driver taking a small load on a
               quiet Saturday must never shrink his own truck.

     upper     a real load that DID NOT fit proves the truck holds less than
               that. It can only lower the number, and planning stays strictly
               below it — never AT the amount that was refused.

   Returns planning_je: null for "cannot be planned", never 0, because 0 is a
   number and arithmetic will carry it happily into a plan. */
/* WHAT A TRUCK IS PLANNED AT BEFORE ANY LEARNING (P2R).
   The owner's stated number when he gave one, otherwise the model from the
   bed's published size. Learning is judged against THIS — a "miss" only means
   something below it, a "fit" only teaches anything above it — so it is stated
   once and shared, rather than re-derived in two files that could drift. */
export function baseCapacity(truck) {
  if (!truck) return null;
  const evidence = String(truck.capacity_evidence || 'UNKNOWN').toUpperCase();
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const stated = (evidence === 'ESTIMATED' || evidence === 'OBSERVED') ? num(truck.capacity_juniors) : null;
  if (stated !== null) return stated;
  return num(truck.model_planning_je);
}

export function capacityDetail(truck) {
  const none = { planning_je: null, basis: 'NO_TRUCK', model_je: null,
                 observed_lower_je: null, observed_upper_je: null, evidence: 'NO_TRUCK' };
  if (!truck) return none;

  const evidence = String(truck.capacity_evidence || 'UNKNOWN').toUpperCase();
  const quantum = Number(truck.planning_quantum_je) > 0 ? Number(truck.planning_quantum_je) : 0.05;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

  const stated = (evidence === 'ESTIMATED' || evidence === 'OBSERVED')
    ? num(truck.capacity_juniors) : null;
  /* UNKNOWN MEANS UNKNOWN, WHATEVER ELSE IS IN THE ROW (port of Stage K1, 7223ea9, OS1).
   *
   * `stated === null` let the computed model through no matter what the evidence said, so a truck
   * recorded UNKNOWN with a surviving model answered 2.65 here and was refused by approval: one
   * question, two answers, and a Saturday planned on the wrong one (2026-09-12). The write path
   * below now stops that row being created, and this stops an older one being believed.
   *
   * This applies to the MODEL, not to a proven load: "a real load alone is enough to plan a truck
   * that had no model" is a deliberate rule with a test on it (capacity-model). Whether that truck
   * may be PLANNED is approval's question, answered once by planningCapacityOf below. */
  const model = evidence !== 'UNKNOWN' && (evidence === 'MODEL_ESTIMATE' || stated === null)
    ? num(truck.model_planning_je) : null;
  const lower = num(truck.observed_lower_je);
  const upper = num(truck.observed_upper_je);

  let base = stated !== null ? stated : model;
  let basis = stated !== null
    ? (evidence === 'OBSERVED' ? 'OBSERVED' : 'OWNER_ESTIMATE')
    : (model !== null ? 'MODEL_ESTIMATE' : 'UNKNOWN');

  if (base === null && lower === null) {
    return { ...none, evidence, planning_je: null, basis: 'UNKNOWN' };
  }
  if (base === null) { base = lower; basis = 'OBSERVED'; }

  /* TWO REAL EVENTS THAT CANNOT BOTH BE TRUE (5.0H.56, Part 23).
   *
   * A load of 1.4 that fitted and a load of 1.2 that did not are both things
   * somebody watched happen, and no arithmetic reconciles them. The old code
   * would quietly take `upper - quantum` and plan against 1.15 — a number below
   * an amount this truck has PROVED it can carry, produced by silently
   * believing one witness over another.
   *
   * There are real explanations — a different stacking style, the wrong truck
   * selected that day, a load record that was wrong, straps that would not
   * reach — and every one of them is something a person resolves by knowing
   * the business. So the contradiction is surfaced with both events attached
   * and the truck FAILS CLOSED, which costs one conversation. Planning against
   * a number invented from a contradiction costs a Saturday. */
  if (lower !== null && upper !== null && lower >= upper) {
    return {
      planning_je: null,
      basis: 'EVIDENCE_CONFLICT',
      evidence,
      model_je: num(truck.model_capacity_je),
      model_planning_je: num(truck.model_planning_je),
      observed_lower_je: lower,
      observed_upper_je: upper,
      conflict: {
        what: 'This truck has carried ' + lower + ' Juniors and has also failed to ' +
              'carry ' + upper + '. Both cannot be true.',
        why: 'Usually a different stacking style, the wrong truck recorded, or a ' +
             'load written down wrong.',
        who: 'Somebody who was at the barn.',
        action: 'CHECK THE TWO LOADS'
      }
    };
  }

  let planning = base;
  /* THE OWNER'S 1 / 2 / 3 RULE (P2R, 2026-09-21).
   *
   * This used to plan at `upper - quantum` the moment ONE "did not fit" existed,
   * and at the largest single fit the moment one existed — both permanently,
   * for every future day, from a single observation of any quality. The owner's
   * policy is that one strong observation is STORED, two raise a concern, and
   * only three consistent ones may move the number. `learnCapacity` applies
   * that rule and writes `working_capacity_je`; this only reads the result.
   *
   * The raw bounds above are still used — to detect a contradiction and fail
   * closed, and to explain the number on a screen — but no single observation
   * sets the plan any more. */
  const working = num(truck.working_capacity_je);
  if (working !== null) {
    planning = working;
    basis = 'WORKING_ESTIMATE';
  }

  /* Down to the grid, never up. Fake precision in one direction is a rounding
     error; in the other it is a driver arriving without enough wood. */
  planning = Math.floor((planning + 1e-9) / quantum) * quantum;
  planning = Math.round(planning * 1000) / 1000;

  /* TODAY'S TRUTH, which does not wait for three Saturdays — and is applied AFTER
   * the grid floor above, on purpose. That floor exists to stop an ESTIMATE
   * claiming precision it does not have. Today's number is not an estimate: the
   * truck physically carried exactly this, counted spare and all, this morning.
   * Flooring it to the grid planned the truck below a load it had just carried
   * (1.052 became 1.05), and the repair was then refused for a truck that could
   * not hold one Junior and its spare — which it had just held.
   *
   * A truck that would not take its planned load this morning is planned as the
   * truck it actually is for the rest of THIS day. `day_capacity_je` is attached
   * only when the truck was loaded for a specific date (see trucksByDriver), so
   * tomorrow's plan cannot see it — which is the whole point of keeping it apart
   * from learning. It can only ever LOWER today's number: a report that the
   * truck was full is not evidence it holds more. */
  const today = num(truck.day_capacity_je);
  if (today !== null && today < planning) {
    planning = today;
    basis = 'TODAY_OBSERVED';
  }

  if (!(planning > 0)) return { ...none, evidence, planning_je: null, basis: 'UNKNOWN' };

  return {
    planning_je: planning,
    basis,
    evidence,
    model_je: num(truck.model_capacity_je),
    model_planning_je: num(truck.model_planning_je),
    observed_lower_je: lower,
    observed_upper_je: upper,
    working_capacity_je: working,
    day_capacity_je: today,
    capacity_concern: truck.capacity_concern || null
  };
}

/* How a person says each stored value. Anything not listed falls back to the
   stored word in lower case, so a new truck type never renders as a constant. */
const TRUCK_WORDS = {
  HALF_TON: 'Half-ton', THREE_QUARTER_TON: 'Three-quarter-ton', ONE_TON: 'One-ton',
  COMPACT: 'Compact', MID_SIZE: 'Mid-size', FULL_SIZE: 'Full-size', UNKNOWN: 'Size not set',
  PICKUP: 'pickup', TRAILER: 'trailer', FLATBED: 'flatbed', DUMP: 'dump truck',
  BOX_TRUCK: 'box truck', SUV: 'SUV',
  STACKED: 'stacked by hand', THROWN: 'thrown in', DUMPED: 'dumped'
};

export function evidenceOf(truck) {
  if (!truck) return 'NO_TRUCK';
  const e = String(truck.capacity_evidence || 'UNKNOWN').toUpperCase();
  return EVIDENCE.indexOf(e) === -1 ? 'UNKNOWN' : e;
}

/* Can this driver be given work on a route the Operator is about to approve?
   One function, so approval, the day blockers, the planner and the UI cannot
   drift apart again. */
export function readiness(truck) {
  if (!truck) {
    return { ready: false, evidence: 'NO_TRUCK', capacity: null,
      what: 'No truck on file.',
      why: 'A plan cannot say how many deliveries fit in a truck nobody has described.',
      who: 'The driver fills this in on their phone; the Operator can also enter it.',
      action: 'ADD TRUCK' };
  }
  const evidence = evidenceOf(truck);
  const capacity = capacityOf(truck);
  if (evidence === 'UNKNOWN') {
    return { ready: false, evidence, capacity: null, truck_id: truck.id,
      what: 'The truck is on file but its capacity is UNKNOWN.',
      why: 'UNKNOWN means unknown. Truck size and bed dimensions describe the ' +
        'truck; they are not a measurement of what fits.',
      who: 'Whoever loads it — the driver, or the Operator after a delivery.',
      action: 'RECORD CAPACITY' };
  }
  if (capacity === null) {
    /* The 0020 triggers make this unreachable through a normal write; it stays
       because a row from before those triggers could still look like this. */
    return { ready: false, evidence, capacity: null, truck_id: truck.id,
      what: 'The evidence says ' + evidence + ' but there is no usable number.',
      why: 'A label without a number cannot be planned with.',
      who: 'The person who recorded the evidence.',
      action: 'RECORD CAPACITY' };
  }
  return { ready: true, evidence, capacity, truck_id: truck.id,
    what: capacity + ' junior-equivalents, ' + evidence.toLowerCase() + '.',
    why: null, who: null, action: null };
}

/* THE ONLY CAPACITY A PLAN MAY BE BUILT FROM (port of Stage K0, d2180cd, OS1).
 *
 * Approval asks readiness(); the planner asked capacityOf(). They disagreed about two shapes (an
 * UNKNOWN truck with a model number, and an UNKNOWN truck with only a proven load), and every
 * disagreement is the same failure: the day is planned, Lyle reviews it, and APPROVE & SEND
 * refuses it. So a plan asks approval's question. Null means "cannot be planned": never 0 (a
 * number arithmetic will carry into a plan) and never a guess (which would plan an unmeasured
 * truck as if it held whatever the model said). The day blockers ask the same function, so the
 * driver left out is named on the screen with readiness()'s one action (RECORD CAPACITY). */
export function planningCapacityOf(truck) {
  return readiness(truck).ready ? capacityOf(truck) : null;
}

/* ---------------------------------------------------------------------------
   A DRIVER MAY HAVE MORE THAN ONE TRUCK (5.0H.56).

   One driver has his own truck and access to his father's, and the two have
   materially different beds. So "the driver's truck" is no longer a question
   with one answer — but "the driver's truck ON SATURDAY" is, and that is the
   question every caller actually meant.

   THE RESOLUTION ORDER, and why each step is in it:

     1. the truck chosen for that day     somebody decided; that decision wins
     2. the driver's only active truck    nothing to choose, so nothing to ask
     3. NOTHING                           two or more, and nobody has said which

   Step 3 is the point. Returning "the biggest" or "the last one used" would be
   the software deciding which of somebody's vehicles they are bringing, which
   is a permission a person gives. So it returns null and the day fails closed,
   visibly, with a question a human can answer in one tap.
   --------------------------------------------------------------------------- */

/* Every truck a driver could bring, keyed by driver. */
/* THE TRUCK, AS A PERSON WOULD SAY IT (5.0H.56 continuation, Item 2).
 *
 * "Which truck Saturday?" is only answerable if the options are the words the
 * driver and the Operator already use. A row id is not an answer, and neither
 * is "PICKUP / HALF_TON". Lowell has a Frontier and his father's Silverado, so
 * the model name is what distinguishes them and it goes first.
 *
 * `name` is whatever was typed when the truck was created and is often the
 * useful thing ("Dad's Silverado"), so it wins when it is more than a
 * placeholder. Everything else is a fallback chain down to the id, because a
 * screen asking a question must always be able to render both choices. */
export function describeTruck(t) {
  if (!t) return '';
  const named = String(t.name || '').trim();
  const built = [t.make, t.model].filter(Boolean).join(' ').trim();

  /* A NAME THAT DISTINGUISHES NOTHING IS NOT A NAME. Most trucks were created
     with whatever was in the field at the time — "Truck", "My truck", "Pickup".
     Offering Lowell a choice between "Truck" and "Dad's Silverado" tells him
     nothing about the first option, so a generic name loses to the make and
     model, and a name that merely repeats the make and model adds nothing
     either. A name a person actually chose beats both. */
  const generic = /^(the )?(my )?(truck|pickup|vehicle|car|van|trailer|main|primary|default)s?$/i;
  if (named && !generic.test(named) && named.toLowerCase() !== built.toLowerCase()) return named;
  if (built) return (t.year ? String(t.year) + ' ' : '') + built;
  if (named) return named;
  const shape = [t.truck_size, t.truck_type].filter(Boolean).join(' ').replace(/_/g, ' ');
  return shape || String(t.id || 'truck');
}

export async function allTrucksByDriver(db, { practiceSessionId = null } = {}) {
  const { results = [] } = practiceSessionId
    ? await db.prepare(`SELECT * FROM trucks WHERE active = 1 AND practice_session_id = ?`)
        .bind(practiceSessionId).all()
    : await db.prepare(`SELECT * FROM trucks WHERE active = 1 AND practice_session_id IS NULL`).all();
  const map = new Map();
  for (const t of results) {
    if (!t.driver_id) continue;
    if (!map.has(t.driver_id)) map.set(t.driver_id, []);
    map.get(t.driver_id).push(t);
  }
  return map;
}

/* Which truck each driver is bringing on one date. */
export async function dayTruckChoices(db, date, { practiceSessionId = null } = {}) {
  if (!date) return new Map();
  const { results = [] } = practiceSessionId
    ? await db.prepare(
        `SELECT * FROM driver_day_truck WHERE delivery_date = ? AND practice_session_id = ?`
      ).bind(date, practiceSessionId).all().catch(() => ({ results: [] }))
    : await db.prepare(
        `SELECT * FROM driver_day_truck WHERE delivery_date = ? AND practice_session_id IS NULL`
      ).bind(date).all().catch(() => ({ results: [] }));
  const map = new Map();
  for (const r of results) map.set(r.driver_id, r);
  return map;
}

/* THE MAP EVERY PLANNING CALLER WANTS: driver → the one truck for this day, or
   absent when the driver has several and nobody has chosen. Callers that pass
   no date keep the old single-truck behaviour, which is what a driver with one
   truck has always meant. */
/* TODAY'S CAPACITY TRUTH for every truck on a date (P2R). A copy of the truck
   carries it; the shared truck object is never mutated, so tomorrow's plan —
   which asks for a different date — cannot pick it up. */
async function withDayCapacity(db, date, truck) {
  if (!truck || !date) return truck;
  const row = await db.prepare(
    `SELECT capacity_je FROM truck_day_capacity WHERE delivery_date = ? AND truck_id = ?`)
    .bind(date, truck.id).first().catch(() => null);
  return row && Number(row.capacity_je) > 0 ? { ...truck, day_capacity_je: Number(row.capacity_je) } : truck;
}

/* ONE ANSWER PER REQUEST (today-speed-2): TODAY asks for the same day's trucks from the sent-day facts, the day packet and
   the repair check. Kept per coalescing binding (per request) and per write generation, so a write starts afresh. */
const TRUCK_MEMO = new WeakMap();
export function trucksByDriver(db, opts = {}) {
  if (!db || !db.__coalescing) return trucksByDriverRead(db, opts);
  let m = TRUCK_MEMO.get(db);
  if (!m) { m = new Map(); TRUCK_MEMO.set(db, m); }
  const key = (opts.practiceSessionId || '') + '|' + (opts.date || '') + '|' + ((db.stats && db.stats.writes) || 0);
  if (!m.has(key)) { const p = trucksByDriverRead(db, opts); m.set(key, p); p.catch(() => m.delete(key)); }
  /* Each caller gets its own copy of the map. */
  return m.get(key).then((x) => (x ? structuredClone(x) : x));
}
async function trucksByDriverRead(db, { practiceSessionId = null, date = null } = {}) {
  /* The fleet, the day's choices and the day's capacities asked together: one round trip. */
  const capP = date ? db.prepare(`SELECT truck_id, capacity_je FROM truck_day_capacity WHERE delivery_date = ?`).bind(date).all() : null;
  if (capP) capP.catch(() => {});
  const [all, chosen] = await Promise.all([allTrucksByDriver(db, { practiceSessionId }),
    date ? dayTruckChoices(db, date, { practiceSessionId }) : Promise.resolve(new Map())]);
  const map = new Map();
  for (const [driverId, list] of all) {
    if (!list.length) continue;
    const pick = chosen.get(driverId);
    if (pick) {
      const t = list.find((x) => x.id === pick.truck_id);
      /* A choice naming a truck that is no longer active is not a choice. */
      if (t) { map.set(driverId, t); continue; }
    }
    if (list.length === 1) { map.set(driverId, list[0]); continue; }
    /* Several trucks, no choice: deliberately absent. */
  }
  if (date && map.size) {
    /* ONE READ FOR THE WHOLE FLEET, NOT ONE PER TRUCK. This used to ask withDayCapacity() truck by truck, each a D1 round trip;
       TODAY asks for several days' trucks several times (the day packet, the feasibility floor, the sent-day facts), so a
       roster of N trucks cost N trips per call and TODAY grew with the fleet. The answer for a truck is the same. */
    let byTruck = new Map();
    try {
      const { results = [] } = await capP;
      byTruck = new Map(results.map((r) => [r.truck_id, Number(r.capacity_je)]));
    } catch { /* no day-capacity table or row: the truck keeps its own capacity, as before */ }
    for (const [driverId, t] of map) {
      const cap = byTruck.get(t.id);
      map.set(driverId, cap && cap > 0 ? { ...t, day_capacity_je: cap } : t);
    }
  }
  return map;
}

/* Why a driver has no resolved truck, in the words a screen can use. */
export async function truckAmbiguity(db, driverId, { practiceSessionId = null, date = null } = {}) {
  const all = await allTrucksByDriver(db, { practiceSessionId });
  const list = all.get(driverId) || [];
  if (list.length <= 1) return null;
  const chosen = date ? await dayTruckChoices(db, date, { practiceSessionId }) : new Map();
  if (chosen.get(driverId)) return null;
  return {
    kind: 'TRUCK_NOT_CHOSEN',
    what: 'This driver has more than one truck and nobody has said which one is coming.',
    why: 'Which truck it is changes how much fits, so it changes the whole day.',
    who: 'You, on this screen — one tap.',
    action: 'CHOOSE TRUCK',
    options: list.map((t) => ({
      truck_id: t.id,
      described_as: t.described_as || [t.year, t.make, t.model].filter(Boolean).join(' ') || 'Truck',
      capacity_juniors: t.capacity_juniors === null || t.capacity_juniors === undefined
        ? null : Number(t.capacity_juniors),
      capacity_evidence: t.capacity_evidence || 'UNKNOWN'
    }))
  };
}

export async function truckForDriver(db, driverId, { practiceSessionId = null, date = null } = {}) {
  const map = await trucksByDriver(db, { practiceSessionId, date });
  return map.get(driverId) || null;
}

/* WHOSE ANSWER IT WAS, in the words a screen prints beside the truck (truck-pick-1): "Lowell chose" for his own tap on
   the Driver app. A choice made in the Operator needs no words (either owner may have made it, so "you" could be
   wrong). Both plan the same; this only says when the driver answered himself. */
export function chosenByWords(chosenBy, driverName) {
  const first = String(driverName || '').trim().split(/\s+/)[0] || 'The driver';
  switch (String(chosenBy || '').toUpperCase()) {
    case 'DRIVER_CHOSE': case 'DRIVER_CHANGED': case 'DRIVER_CONFIRMED': return first + ' chose';
    default: return null;
  }
}

/* THE TRUCK "MY TRUCK" DESCRIBES (truck-pick-1). With one truck it is that truck, exactly as before. With two
   (his own and his father's, added from the Driver app's "A different truck"), truckForDriver() without a date is
   rightly nothing, which left his My truck page empty and made its save add a third truck. So the page describes
   the truck he is bringing next (the nearest upcoming day choice), or else the first one he had. This is a
   question about which form to fill in, never about planning: the planner still asks truckForDriver() by date. */
export async function profileTruckForDriver(db, driverId, { today = null } = {}) {
  const only = await truckForDriver(db, driverId);
  if (only) return only;
  const list = (await allTrucksByDriver(db)).get(driverId) || [];
  if (!list.length) return null;
  const next = today ? await db.prepare(
    `SELECT truck_id FROM driver_day_truck
      WHERE driver_id = ? AND delivery_date >= ? AND practice_session_id IS NULL
      ORDER BY delivery_date LIMIT 1`).bind(driverId, today).first().catch(() => null) : null;
  const chosen = next && list.find((t) => t.id === next.truck_id);
  if (chosen) return chosen;
  return list.slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
    String(a.id).localeCompare(String(b.id)))[0];
}

/* ---------------------------------------------------------------------------
   VALIDATION — the same rules whichever app is writing.
   --------------------------------------------------------------------------- */
/* VIN (OS1, 0080). Normalized to upper case with spaces and dashes removed. A VIN is 17 characters
   without I, O or Q; position 9 is a check digit for every vehicle sold in North America since 1981,
   so a misread photo is caught here instead of being stored. Nothing is ever inferred: no VIN given
   means none stored. */
export function normalizeVin(v) {
  return String(v || '').toUpperCase().replace(/[\s-]/g, '');
}
const VIN_VALUES = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7,
  R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
export function vinProblem(raw) {
  const v = normalizeVin(raw);
  if (v.length !== 17) return 'A VIN is 17 characters; this one has ' + v.length + '. Check the photo again.';
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return 'A VIN never contains I, O or Q. Check the photo again.';
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = v[i];
    const n = /[0-9]/.test(c) ? Number(c) : VIN_VALUES[c];
    sum += n * VIN_WEIGHTS[i];
  }
  const check = sum % 11 === 10 ? 'X' : String(sum % 11);
  if (v[8] !== check) return 'That VIN does not pass its check digit, so one character is probably misread. Check the photo again.';
  return null;
}
export const vinLast6 = (v) => (v ? '…' + String(v).slice(-6) : null);

export function validateProfile(p) {
  if (!p || typeof p !== 'object') return 'Body must be a JSON object';
  if (!String(p.driver_id || '').trim()) return 'driver_id is required';
  if (p.vin !== undefined && p.vin !== null && String(p.vin).trim() !== '') {
    const vp = vinProblem(p.vin); if (vp) return vp;
  }

  const type = p.truck_type ? String(p.truck_type).toUpperCase().trim() : null;
  if (type && TRUCK_TYPES.indexOf(type) === -1) {
    return 'truck_type must be one of ' + TRUCK_TYPES.join(', ');
  }
  const size = p.truck_size ? String(p.truck_size).toUpperCase().trim() : null;
  if (size && TRUCK_SIZES.indexOf(size) === -1) {
    return 'truck_size must be one of ' + TRUCK_SIZES.join(', ');
  }
  const stack = p.stacking_method ? String(p.stacking_method).toUpperCase().trim() : null;
  if (stack && STACKING.indexOf(stack) === -1) {
    return 'stacking_method must be one of ' + STACKING.join(', ');
  }
  const cover = p.cover_method ? String(p.cover_method).toUpperCase().trim() : null;
  if (cover && COVER.indexOf(cover) === -1) {
    return 'cover_method must be one of ' + COVER.join(', ');
  }

  for (const key of Object.keys(DIM_BOUNDS)) {
    const raw = p[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    const [lo, hi] = DIM_BOUNDS[key];
    if (!Number.isFinite(n) || n < lo || n > hi) {
      return key.replace(/_/g, ' ') + ' must be between ' + lo + ' and ' + hi + ' inches, ' +
        'or left blank';
    }
  }

  const evidence = String(p.capacity_evidence || 'UNKNOWN').toUpperCase().trim();
  if (EVIDENCE.indexOf(evidence) === -1) {
    return 'capacity_evidence must be UNKNOWN, ESTIMATED or OBSERVED';
  }
  if (evidence === 'UNKNOWN') return null;

  const cap = Number(p.capacity_juniors);
  if (!Number.isFinite(cap) || cap <= 0) {
    return evidence === 'OBSERVED'
      ? 'An observed capacity needs the number of junior-equivalents that actually fit'
      : 'An estimated capacity needs a positive junior-equivalent number';
  }
  if (cap > 20) return 'That is more than 20 junior-equivalents in one truck — check it';
  if (!String(p.evidence_note || '').trim()) {
    return evidence === 'OBSERVED'
      ? 'Say what actually fit, so the number can be checked later'
      : 'Say what the estimate is based on, so it is not an anonymous guess';
  }
  return null;
}

/* Every column the capacity model computes, named once so a write cannot clear half of them and
   leave a row that half-remembers an old bed (Stage K1). Observed bounds are deliberately absent. */
const MODEL_FIELDS = ['model_capacity_je', 'model_planning_je', 'model_computed_at',
  'rail_level_box_cuft', 'rail_level_je', 'box_depth_in', 'effective_area_sqft',
  'cab_rise_above_rails_in', 'stack_height_in', 'hsf_envelope_cuft', 'model_box_cuft',
  'model_box_source', 'capacity_model_rev', 'capacity_envelope', 'capacity_method'];

/* One active truck per driver per data mode, written as an upsert so a driver
   correcting their own entry does not accumulate rows. The 0019 unique index
   is the backstop; this is the ordinary path. */
export function writeProfileStatements(db, p, { actorType, actorId, existing }) {
  const ts = nowIso();
  /* A SAVE THAT DOES NOT MENTION CAPACITY KEEPS WHAT IS KNOWN (5.0H.81E).
     A truck profile saved from the phone (make, model, bed) arrived without a
     capacity_evidence field and was written as UNKNOWN, wiping recorded
     evidence (seen 2026-09-11). The Operator's truck sheet no longer asks
     anyone to guess a capacity either, so it omits the field too. Only a caller
     that names capacity_evidence changes it. */
  const keepCapacity = !!existing &&
    !Object.prototype.hasOwnProperty.call(p || {}, 'capacity_evidence');
  const evidence = keepCapacity
    ? String(existing.capacity_evidence || 'UNKNOWN').toUpperCase().trim()
    : String(p.capacity_evidence || 'UNKNOWN').toUpperCase().trim();
  /* UNKNOWN stores no number at all — the 0020 trigger refuses anything else,
     and this is where that rule is honoured rather than tripped over. */
  const capacity = evidence === 'UNKNOWN' ? 0
    : Number(keepCapacity ? existing.capacity_juniors : p.capacity_juniors);
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const str = (v) => (v === undefined || v === null || v === '' ? null : String(v).toUpperCase().trim());

  /* Free text stays free text — a truck's trim level is not an enum, and
     upper-casing "SuperCrew" into "SUPERCREW" makes the Operator's screen read
     like a shouting match. */
  const free = (v) => (v === undefined || v === null || v === '' ? null : String(v).trim());
  const fields = {
    year: free(p.year), make: free(p.make), model: free(p.model), trim: free(p.trim),
    cab_style: free(p.cab_style), bed_description: free(p.bed_description),
    max_payload_note: free(p.max_payload_note), driver_notes: free(p.driver_notes),
    last_write_key: free(p.write_key),
    /* Omitted = keep what is on file; an empty string clears it deliberately. */
    vin: p.vin === undefined ? ((existing && existing.vin) || null)
      : (String(p.vin).trim() === '' ? null : normalizeVin(p.vin)),
    truck_type: str(p.truck_type), truck_size: str(p.truck_size),
    bed_length_in: num(p.bed_length_in), bed_width_in: num(p.bed_width_in),
    side_height_in: num(p.side_height_in),
    stacking_method: str(p.stacking_method), cover_method: str(p.cover_method),
    capacity_evidence: evidence, capacity_juniors: capacity,
    evidence_note: evidence === 'UNKNOWN' ? null
      : String((keepCapacity ? existing.evidence_note : p.evidence_note) || '').trim(),
    entered_by: actorType, entered_at: ts,
    /* The legacy column is kept in step so nothing reading it sees a different
       story, but it is no longer consulted for a decision anywhere. */
    capacity_source: evidence === 'UNKNOWN' ? 'UNKNOWN' : evidence
  };

  /* ONE FACT IN, AND THE TRUCK STARTS WORKING (5.0H.39).

     The fleet was loaded from manufacturer publications by a script. That left
     a hole: a driver who measures his own bed on his phone got the dimensions
     stored and no capacity, so somebody would have had to run a script to make
     him plannable. Lowell Hargrove is one bed length away from working, and
     "one bed length plus a developer" is not what was promised.

     So the same rev-2 arithmetic runs here, on the one write path every truck
     goes through. Three measurements produce a MODEL_ESTIMATE immediately.

     IT NEVER OVERRULES A PERSON. If somebody has already recorded an owner
     estimate or a real measured capacity, that outranks arithmetic and is left
     exactly as it is — the model only fills a vacuum. */
  const measured = (evidence === 'UNKNOWN' || evidence === 'MODEL_ESTIMATE')
    ? modelFromMeasuredBed({
        bed_length_in: fields.bed_length_in,
        bed_width_in: fields.bed_width_in,
        side_height_in: fields.side_height_in
      })
    : null;

  if (measured) {
    fields.capacity_evidence = 'MODEL_ESTIMATE';
    fields.capacity_source = 'MODEL';
    fields.model_capacity_je = measured.hsf_raw_je;
    fields.model_planning_je = measured.hsf_planning_je;
    fields.rail_level_box_cuft = measured.rail_level_box_cuft;
    fields.rail_level_je = measured.rail_level_je;
    fields.box_depth_in = measured.box_depth_in;
    fields.effective_area_sqft = measured.effective_area_sqft;
    fields.cab_rise_above_rails_in = measured.cab_rise_above_rails_in;
    fields.stack_height_in = measured.stack_height_in;
    fields.hsf_envelope_cuft = measured.hsf_envelope_cuft;
    fields.model_box_cuft = measured.hsf_envelope_cuft;
    fields.model_box_source = measured.box_source;
    fields.capacity_model_rev = CAPACITY_MODEL_REV;
    fields.capacity_envelope = 'HSF_OPERATIONAL_CAB_HEIGHT';
    fields.capacity_method = measured.method;
    fields.model_computed_at = ts;
    fields.evidence_note =
      'MODEL ESTIMATE, rev ' + CAPACITY_MODEL_REV + ', worked out from the bed as ' +
      'measured. HSF loads stacked to about cab height, so planning uses ' +
      measured.hsf_envelope_cuft + ' cu ft / ' + measured.junior_stacked_cuft +
      ' cu ft per stacked Junior. Real loading will improve this on its own. ' +
      'Volume and fit only — nothing here is a weight or safety rating.';
  } else {
    /* A MODEL MAY ONLY EXIST WHILE WHAT IT CAME FROM IS STILL ON FILE (port of Stage K1, OS1).
     *
     * 5.0H.81E cleared a stale model only when a save left NO bed measurements at all, and it did
     * that whatever the model came from. Two things were wrong with that:
     *
     *   a save carrying ONE or TWO of the three dimensions cleared nothing, so UNKNOWN (or a
     *   MODEL_ESTIMATE from a typed bed) kept a model computed from a bed HSF no longer holds;
     *   a model worked out from PUBLISHED manufacturer geometry (the load script's, recorded in
     *   model_box_source) has no typed bed to lose, so an ordinary profile save from the phone
     *   knocked a usable truck out of service.
     *
     * So: UNKNOWN keeps no model at all; a model from the typed bed needs that bed complete; a
     * published model, an owner's stated number and an observed one keep what they had. Observed
     * bounds come from real loads, not the tape measure, and are never touched here. */
    const evidenceNow = String(fields.capacity_evidence || 'UNKNOWN').toUpperCase();
    const fromTypedBed = /^Measured bed /.test(String((existing && existing.model_box_source) || ''));
    if (evidenceNow === 'UNKNOWN' || (evidenceNow === 'MODEL_ESTIMATE' && fromTypedBed)) {
      for (const k of MODEL_FIELDS) fields[k] = null;
      fields.capacity_evidence = 'UNKNOWN';
      fields.capacity_source = 'UNKNOWN';
      fields.capacity_juniors = 0;
      fields.evidence_note = null;
    }
  }

  const statements = [];
  let truckId = existing ? existing.id : newId('trk');

  if (existing) {
    const sets = Object.keys(fields).map((k) => k + ' = ?').join(', ');
    statements.push(db.prepare(
      `UPDATE trucks SET ${sets}, name = ?, updated_at = ? WHERE id = ?`
    ).bind(...Object.values(fields), p.name || existing.name || 'Truck', ts, truckId));
  } else {
    const cols = Object.keys(fields);
    statements.push(db.prepare(
      `INSERT INTO trucks (id, driver_id, name, active, created_at, updated_at, ${cols.join(', ')})
       VALUES (?, ?, ?, 1, ?, ?, ${cols.map(() => '?').join(', ')})`
    ).bind(truckId, p.driver_id, p.name || 'Truck', ts, ts, ...Object.values(fields)));
  }

  statements.push(auditStatement(db, {
    actorType, actorId, action: existing ? 'TRUCK_PROFILE_UPDATED' : 'TRUCK_PROFILE_CREATED',
    entityType: 'truck', entityId: truckId,
    before: existing ? { capacity_evidence: existing.capacity_evidence,
      capacity_juniors: existing.capacity_juniors } : null,
    after: { driver_id: p.driver_id, capacity_evidence: evidence,
      capacity_juniors: capacity, note: fields.evidence_note }
  }));

  return { truckId, statements };
}

/* The inspectable view: what was claimed, by whom, when, and how strong it is.
   The Operator should not have to read raw rows to answer "why is Saturday
   blocked". */
export function profileView(truck) {
  if (!truck) return null;
  const r = readiness(truck);
  return {
    truck_id: truck.id,
    driver_id: truck.driver_id,
    name: truck.name,
    year: truck.year, make: truck.make, model: truck.model, trim: truck.trim,
    cab_style: truck.cab_style, bed_description: truck.bed_description,
    driver_notes: truck.driver_notes,
    max_payload_note: truck.max_payload_note,
    /* Only the last six characters leave the server in a list view (OS1). */
    has_vin: !!truck.vin, vin_last6: vinLast6(truck.vin),
    /* The description the driver typed, as one line for the Operator's board. */
    described_as: [truck.year, truck.make, truck.model, truck.trim]
      .filter(Boolean).join(' ') || null,
    truck_type: truck.truck_type,
    truck_size: truck.truck_size,
    bed_length_in: truck.bed_length_in,
    bed_width_in: truck.bed_width_in,
    side_height_in: truck.side_height_in,
    stacking_method: truck.stacking_method,
    cover_method: truck.cover_method,
    capacity_evidence: r.evidence,
    capacity_juniors: r.capacity,
    evidence_note: truck.evidence_note,
    entered_by: truck.entered_by,
    entered_at: truck.entered_at,
    ready: r.ready,
    /* Said out loud, because an estimate that looks as strong as a measurement
       is how a plan quietly becomes fiction. */
    strength: r.evidence === 'OBSERVED' ? 'Measured — this is what actually fit.'
      : r.evidence === 'ESTIMATED' ? 'Estimated — someone worked it out. Confirm it on a real load.'
      : r.evidence === 'NO_TRUCK' ? 'No truck on file.'
      : 'Unknown — nothing has been recorded.',
    /* THE TRUCK, IN THE WORDS A DRIVER USED TO DESCRIBE IT (5.0H.24A).

       The pieces were all stored and none of them were ever assembled, so
       nothing in the app could say "2017 Toyota Tacoma TRD Off-Road" — the
       facts existed in seven columns and appeared nowhere a person reads.

       Two lines, deliberately: what the truck IS, then how it is built. Both
       are identity. Neither is a capacity, and `capacity_display` right beside
       them says so out loud when nobody has measured it. */
    identity: [truck.year, truck.make, truck.model, truck.trim]
      .filter(Boolean).join(' ') || null,
    configuration: [truck.cab_style, truck.bed_description]
      .filter(Boolean).join(' · ') || null,
    /* "Not set" rather than "UNKNOWN" or a zero. A zero reads as a measurement
       of nothing; this reads as the question it actually is. */
    /* THE NUMBER A PERSON IS SHOWN IS THE NUMBER THE PLANNER USES (5.0H.39).

       This read `capacity_juniors` directly, which is only where an owner's own
       estimate or a real measurement lives. A truck whose capacity came from
       the rev-2 model therefore displayed "0 Juniors" — the exact "unknown must
       never read as zero" failure this file was written to prevent, wearing a
       new hat. It goes through the one authority now, so what the screen says
       and what the day is planned on cannot disagree. */
    capacity_display: (() => {
      const je = capacityOf(truck);
      if (je === null) return 'Not set';
      return je === 1 ? '1 Junior' : je + ' Juniors';
    })(),
    capacity_basis: Number(truck.working_capacity_je) > 0
        ? 'Working estimate from real loads — not a measurement'
      : r.evidence === 'OBSERVED' ? 'Measured on a real run'
      : r.evidence === 'ESTIMATED' ? 'Your estimate'
      : r.evidence === 'MODEL_ESTIMATE'
        ? 'Worked out from the bed — not measured on a real run yet'
      : null,
    /* WORDS, NOT CONSTANTS.

       This read "HALF_TON · PICKUP · STACKED" on a seventeen-year-old's phone.
       Those are database values, and shouting them at a driver at 7am is the
       app talking to itself. The facts are identical — this is the same three
       fields in the same order — but said the way a person says them.

       It stays DESCRIPTION. Nothing here is ever turned into a capacity. */
    describes: [truck.truck_size, truck.truck_type, truck.stacking_method]
      .filter(Boolean)
      .map((v) => TRUCK_WORDS[String(v).toUpperCase()] ||
        String(v).toLowerCase().replace(/_/g, ' '))
      .join(' · ') || null,
    describes_note: 'Type, size and dimensions describe the truck. They are never ' +
      'used to work out a capacity.'
  };
}
