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

export const EVIDENCE = ['UNKNOWN', 'ESTIMATED', 'OBSERVED'];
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
  if (!truck) return null;
  const evidence = String(truck.capacity_evidence || 'UNKNOWN').toUpperCase();
  if (evidence !== 'ESTIMATED' && evidence !== 'OBSERVED') return null;
  const n = Number(truck.capacity_juniors);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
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

/* Every active production truck, keyed by driver. One query, because the
   planner, the blockers and approval all need the same map. */
export async function trucksByDriver(db, { practiceSessionId = null } = {}) {
  const { results = [] } = practiceSessionId
    ? await db.prepare(`SELECT * FROM trucks WHERE active = 1 AND practice_session_id = ?`)
        .bind(practiceSessionId).all()
    : await db.prepare(`SELECT * FROM trucks WHERE active = 1 AND practice_session_id IS NULL`).all();
  const map = new Map();
  for (const t of results) if (t.driver_id) map.set(t.driver_id, t);
  return map;
}

export async function truckForDriver(db, driverId, { practiceSessionId = null } = {}) {
  return practiceSessionId
    ? await db.prepare(
        `SELECT * FROM trucks WHERE driver_id = ? AND active = 1 AND practice_session_id = ?`
      ).bind(driverId, practiceSessionId).first()
    : await db.prepare(
        `SELECT * FROM trucks WHERE driver_id = ? AND active = 1 AND practice_session_id IS NULL`
      ).bind(driverId).first();
}

/* ---------------------------------------------------------------------------
   VALIDATION — the same rules whichever app is writing.
   --------------------------------------------------------------------------- */
export function validateProfile(p) {
  if (!p || typeof p !== 'object') return 'Body must be a JSON object';
  if (!String(p.driver_id || '').trim()) return 'driver_id is required';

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

/* One active truck per driver per data mode, written as an upsert so a driver
   correcting their own entry does not accumulate rows. The 0019 unique index
   is the backstop; this is the ordinary path. */
export function writeProfileStatements(db, p, { actorType, actorId, existing }) {
  const ts = nowIso();
  const evidence = String(p.capacity_evidence || 'UNKNOWN').toUpperCase().trim();
  /* UNKNOWN stores no number at all — the 0020 trigger refuses anything else,
     and this is where that rule is honoured rather than tripped over. */
  const capacity = evidence === 'UNKNOWN' ? 0 : Number(p.capacity_juniors);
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
    truck_type: str(p.truck_type), truck_size: str(p.truck_size),
    bed_length_in: num(p.bed_length_in), bed_width_in: num(p.bed_width_in),
    side_height_in: num(p.side_height_in),
    stacking_method: str(p.stacking_method), cover_method: str(p.cover_method),
    capacity_evidence: evidence, capacity_juniors: capacity,
    evidence_note: evidence === 'UNKNOWN' ? null : String(p.evidence_note || '').trim(),
    entered_by: actorType, entered_at: ts,
    /* The legacy column is kept in step so nothing reading it sees a different
       story, but it is no longer consulted for a decision anywhere. */
    capacity_source: evidence === 'UNKNOWN' ? 'UNKNOWN' : evidence
  };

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
    capacity_display: r.evidence === 'UNKNOWN' || truck.capacity_juniors === null
      ? 'Not set'
      : (Number(truck.capacity_juniors) === 1
          ? '1 Junior' : Number(truck.capacity_juniors) + ' Juniors'),
    capacity_basis: r.evidence === 'OBSERVED' ? 'Measured on a real run'
      : r.evidence === 'ESTIMATED' ? 'Your estimate'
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
