/* SAME-DAY READINESS AND RETURN (5.0H.13, Gate 3, finding F).

   `drivers.training_status = 'READY'` means "this person has been trained". It
   has no date and no route. Using it to answer "can this driver leave the barn
   this morning" would both give the wrong answer and destroy the only record
   of who is actually trained — so departure readiness is its own thing.

   Two kinds of item, kept apart on purpose:

     DRIVER_OWNED  the driver confirms something about themselves — fuel,
                   gloves, water, boots. Nobody else can know it, and nothing
                   has to come back.
     HSF_OWNED     HSF property. Confirming it going out CREATES A CUSTODY
                   RECORD, because the end-of-day question is not "was the box
                   ticked" but "where is the moisture meter and who has it".

   The Operator's normal view is one word per driver — READY or NOT READY — and
   the checklist is there to inspect when the answer is NOT READY. They should
   never have to read fourteen items out loud down a phone. */

import { newId, nowIso, auditStatement } from './db.mjs';
import { businessDate } from './business-date.mjs';

/* The list is data, not code, so adding "chains in December" is one line and
   the Operator's screen, the Driver's screen and the gate all move together.

   WHAT HOLDS THE TRUCK AT THE BARN (driver-redesign-1, owner's decision via the coordinator 2026-10-18: "keep it
   simple for the drivers"). The Driver app's START TODAY asks four things, fresh, that morning: the wheelbarrow,
   the strap, the blower or broom (owner 2026-10-24: the three are on the same level) and the moisture meter (every
   stop uses the meter). Those four and the system LOAD CHECKED are the REQUIRED departure items; a truck missing one
   is refused (DEPARTURE_CHECKLIST_INCOMPLETE), exactly as before.
   Everything else on the list (fuel, phone, water, gloves and boots, the shirt, offline media)
   is now `optional`: it stays on the checklist (Help, on the phone) and on the Operator's screen, a driver can
   still tick it or say it is missing, and leaving without ticking it is an ordinary departure. What is recorded
   as OUTSTANDING is only what the driver actively marked missing (PROBLEM), never an item he simply was not
   asked. No migration: the rows and states are unchanged, only which items gate. */
export const DEPARTURE_ITEMS = [
  { key: 'FUEL',          label: 'Full tank of fuel',            ownership: 'DRIVER_OWNED', why: 'A fuel stop mid-route costs the customer their window.', optional: true },
  { key: 'PHONE',         label: 'Phone charged, charger in the truck', ownership: 'DRIVER_OWNED', why: 'The route, the photos and the payment screens all live on it.', optional: true },
  { key: 'WATER',         label: 'Water',                        ownership: 'DRIVER_OWNED', why: 'Stacking is hot work.', optional: true },
  { key: 'GLOVES_BOOTS',  label: 'Work gloves and proper footwear', ownership: 'DRIVER_OWNED', why: 'Split wood and sneakers do not mix.', optional: true },
  /* IN MY TRUCK RIGHT NOW (release-c gear, owner 2026-10-17: Bowman reached the barn with no wheelbarrow).
     `today_only`: a confirmation counts only on the business day it was made, so a tick from the night
     before does not let the truck leave in the morning (isStaleToday). */
  { key: 'WHEELBARROW',   label: 'Wheelbarrow is in my truck right now', ownership: 'DRIVER_OWNED', why: 'Most stacks are not next to the driveway.', today_only: true },
  { key: 'STRAPS',        label: 'Strap is in my truck right now', ownership: 'DRIVER_OWNED', why: 'A shifting load is the one that ends up on the road.', today_only: true },
  /* THE THIRD OF THE THREE (owner 2026-10-24: "Make sure bringing a blower/broom is on the same level as bringing a
     strap and wheelbarrow. Those are all three very important."). Required and asked fresh at the barn, exactly like
     the wheelbarrow and the strap. */
  { key: 'BLOWER_BROOM',  label: 'Blower or broom is in my truck right now', ownership: 'DRIVER_OWNED', why: 'Leaving the driveway clean is most of the review.', today_only: true },
  { key: 'WEATHER_GEAR',  label: 'Weather and dark gear if needed', ownership: 'DRIVER_OWNED', why: 'Short winter days and rain are normal here.', optional: true },
  { key: 'HSF_SHIRT',     label: 'HSF shirt',                    ownership: 'HSF_OWNED',    why: 'The customer should know who is in their driveway.', optional: true },
  /* Asked on START TODAY with the wheelbarrow and the strap, fresh: a meter ticked last night is not in the truck now. */
  { key: 'MOISTURE_METER',label: 'Moisture meter',               ownership: 'HSF_OWNED',    why: 'It answers the one question customers ask most.', today_only: true },
  /* HSF GIVES YOU (owner Bray 2026-11-22: "we provide HSF shirt, and moisture meter, and envelope for payment"). Handed
     out at the barn with the shirt and the meter; optional like the shirt, so it never holds a truck. `custody: false`:
     the envelope comes back WITH the cash and checks (the return list's CASH_CHECKS, and the cash custody Lyle closes
     when he marks the money received), so it opens no equipment_custody row of its own that nothing would ever close. */
  { key: 'PAYMENT_ENVELOPE', label: 'HSF payment envelope (cash and checks go in it)', ownership: 'HSF_OWNED', why: 'Every cash and check payment comes back in one place.', optional: true, custody: false },
  { key: 'LOCATION',      label: 'Location sharing on if required', ownership: 'DRIVER_OWNED', why: 'So somebody knows where the truck is.', optional: true },
  /* THE TWO THE PHONE CAN ANSWER ITSELF (P2, 2026-09-20).
   *
   * Asking a driver at 7am to tick "photos saved offline" is asking him to vouch for a cache he
   * cannot see, and asking him to tick "load checked against the route" as a SEPARATE item from
   * the load screen he has just used is asking him to confirm the same thing twice. Neither tap
   * makes anything truer. Both are facts the software holds: whether the route packet cached, and
   * whether the manifest it generated matches the stops it generated it from.
   *
   * `system: true` means the phone confirms it from real state and the human is never asked. It
   * is still a REQUIRED item — a phone that has not cached its media is genuinely not ready to
   * leave — it is simply not a question for a person. What the driver physically has in the
   * truck stays the driver's to confirm; nobody else can see it. */
  /* Optional since driver-redesign-1: a phone short of a cached photo still runs the route; the phone says so itself. */
  { key: 'OFFLINE_MEDIA', label: 'Package photos and payment/review codes saved offline', ownership: 'DRIVER_OWNED', system: true, why: 'Half these driveways have no signal.', optional: true },
  { key: 'LOAD_CHECKED',  label: 'Load checked against the route', ownership: 'DRIVER_OWNED', system: true, why: 'The wrong load is a wasted trip for everyone on it.' }
];

export const RETURN_ITEMS = [
  { key: 'HSF_SHIRT',      label: 'HSF shirt returned',         ownership: 'HSF_OWNED' },
  { key: 'MOISTURE_METER', label: 'Moisture meter returned',    ownership: 'HSF_OWNED' },
  { key: 'OTHER_EQUIPMENT',label: 'Any other HSF equipment returned', ownership: 'HSF_OWNED', optional: true },
  { key: 'EXTRA_WOOD',     label: 'Extra firewood returned or accounted for', ownership: 'HSF_OWNED' },
  { key: 'CASH_CHECKS',    label: 'Cash and checks handed over', ownership: 'HSF_OWNED' },
  { key: 'ELECTRONIC',     label: 'Venmo and Zelle payments told to the owner (who paid, how much)', ownership: 'DRIVER_OWNED' },
  /* Optional since driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): production has no photo upload, so a
     driver could never truthfully answer it and FINISH DAY waited on it. The after photo is still recorded per stop. */
  { key: 'PHOTOS', label: 'Completion photos uploaded', ownership: 'DRIVER_OWNED', optional: true },
  { key: 'PROBLEMS',       label: 'Anything that went wrong reported', ownership: 'DRIVER_OWNED' },
  { key: 'LOCATION_OFF',   label: 'Location sharing ended',      ownership: 'DRIVER_OWNED', optional: true }
];

export const REQUIRED_DEPARTURE = DEPARTURE_ITEMS.filter((i) => !i.optional).map((i) => i.key);
export const TODAY_ONLY = DEPARTURE_ITEMS.filter((i) => i.today_only).map((i) => i.key);

/* A wheelbarrow, strap or blower/broom CONFIRMED on an earlier business day than `now` is not an answer now: it is
   still to confirm, and the time it was last said is kept beside it (earlier_confirmed_at). */
export function isStaleToday(itemKey, state, confirmedAt, now = Date.now()) {
  if (state !== 'CONFIRMED' || TODAY_ONLY.indexOf(itemKey) === -1) return false;
  const t = Date.parse(confirmedAt || '');
  return Number.isFinite(t) && businessDate(t) < businessDate(now);
}

export async function readinessState(db, driverId, date, { dataMode = 'PRODUCTION', now = Date.now() } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT item_key, state, note, confirmed_by, confirmed_at
       FROM driver_readiness
      WHERE driver_id = ? AND delivery_date = ? AND data_mode = ?`
  ).bind(driverId, date, dataMode).all();
  const byKey = new Map(results.map((r) => [r.item_key, r]));

  const items = DEPARTURE_ITEMS.map((def) => {
    const row = byKey.get(def.key);
    const stale = !!row && isStaleToday(def.key, row.state, row.confirmed_at, now);
    return {
      key: def.key, label: def.label, why: def.why,
      ownership: def.ownership, optional: !!def.optional,
      /* The phone answers this one from real state; it is never drawn as a question. */
      system: !!def.system,
      today_only: !!def.today_only,
      state: stale ? 'PENDING' : (row ? row.state : 'PENDING'),
      note: row ? row.note : null,
      confirmed_by: row && !stale ? row.confirmed_by : null,
      confirmed_at: row && !stale ? row.confirmed_at : null,
      ...(stale ? { earlier_confirmed_at: row.confirmed_at } : {})
    };
  });

  /* A REQUIRED item that is not answered is missing; a required item marked PROBLEM is missing too (a driver
     who says his strap is broken is not ready to leave). An OPTIONAL item marked PROBLEM never holds the truck:
     it is what the driver said he left without, carried as `outstanding` onto the departure record. */
  const missing = items.filter(
    (i) => REQUIRED_DEPARTURE.indexOf(i.key) !== -1 &&
           i.state !== 'CONFIRMED' && i.state !== 'NOT_APPLICABLE');
  const problems = items.filter((i) => i.state === 'PROBLEM');
  const blocking = problems.filter((i) => REQUIRED_DEPARTURE.indexOf(i.key) !== -1);
  const outstanding = problems.filter((i) => REQUIRED_DEPARTURE.indexOf(i.key) === -1);
  const ready = missing.length === 0 && blocking.length === 0;

  return {
    ready,
    items,
    missing: missing.map((i) => ({ key: i.key, label: i.label, why: i.why })),
    problems: problems.map((i) => ({ key: i.key, label: i.label, note: i.note })),
    outstanding: outstanding.map((i) => ({ key: i.key, label: i.label, note: i.note })),
    /* The exact sentence the gate will use, so the Driver app and the refusal
       cannot describe the same state differently. */
    summary: readinessSummary(ready, missing, blocking, outstanding, (x) => x.label)
  };
}

/* EVERY DRIVER'S READINESS IN ONE QUERY (5.0H.19).

   The assignment board called `readinessState` once per driver. On a roster of
   any size that is one database round trip per person just to draw a list, and
   the Workers CPU budget is not generous. Same answer, one query — and it is
   the same code computing it, so the board and the driver's own screen cannot
   drift apart.

   Returns a Map of driver_id → { ready, missing, summary }. */
export async function readinessForDrivers(db, driverIds, date, { dataMode = 'PRODUCTION', now = Date.now() } = {}) {
  const out = new Map();
  const ids = [...new Set((driverIds || []).filter(Boolean))];
  if (!ids.length) return out;

  /* CHUNKED, because SQLite has a hard limit on bound variables and a roster
     is not guaranteed to be small. One `IN (...)` of 693 ids returns
     "too many SQL variables" — a failure that only appears once the data grows,
     which is the worst time to find it. */
  const byDriver = new Map();
  /* D1 caps bound parameters per statement well below SQLite's own limit, so
     the chunk is deliberately small. A roster of 693 in one IN clause returned
     "too many SQL variables" — a failure that only appears once the data grows. */
  const CHUNK = 80;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const q = slice.map(() => '?').join(',');
    const { results = [] } = await db.prepare(
      `SELECT driver_id, item_key, state, confirmed_at
         FROM driver_readiness
        WHERE delivery_date = ? AND data_mode = ? AND driver_id IN (${q})`
    ).bind(date, dataMode, ...slice).all();
    for (const r of results) {
      if (!byDriver.has(r.driver_id)) byDriver.set(r.driver_id, new Map());
      byDriver.get(r.driver_id).set(r.item_key,
        isStaleToday(r.item_key, r.state, r.confirmed_at, now) ? 'PENDING' : r.state);
    }
  }

  for (const id of ids) {
    const states = byDriver.get(id) || new Map();
    const missing = REQUIRED_DEPARTURE.filter((key) => {
      const st = states.get(key);
      return st !== 'CONFIRMED' && st !== 'NOT_APPLICABLE';
    });
    const problems = [...states.entries()].filter(([key, st]) => st === 'PROBLEM' &&
      DEPARTURE_ITEMS.some((i) => i.key === key)).map(([key]) => key);
    const blocking = problems.filter((k) => REQUIRED_DEPARTURE.indexOf(k) !== -1);
    const outstanding = problems.filter((k) => REQUIRED_DEPARTURE.indexOf(k) === -1);
    const label = (key) => {
      const def = DEPARTURE_ITEMS.find((i) => i.key === key);
      return def ? def.label : key;
    };
    const ready = missing.length === 0 && blocking.length === 0;
    out.set(id, {
      ready,
      missing: missing.map((k) => ({ key: k, label: label(k) })),
      outstanding: outstanding.map((k) => ({ key: k, label: label(k) })),
      summary: readinessSummary(ready, missing, blocking, outstanding, label)
    });
  }
  return out;
}

/* ONE SENTENCE FOR ONE STATE, whoever reads it (the refusal, the board, the departure record). */
function readinessSummary(ready, missing, blocking, outstanding, label) {
  if (ready) {
    return outstanding.length
      ? 'Ready to leave. Marked missing: ' + outstanding.map(label).join(', ') + '.'
      : 'Ready to leave.';
  }
  return blocking.length
    ? 'Not ready — ' + blocking.map(label).join(', ') + ' reported as a problem.'
    : 'Not ready — still needed: ' + missing.map(label).join(', ') + '.';
}

/* THE RETURN IS NOT THE DEPARTURE (5.0H.18, Gate 5).

   `driver_readiness` is keyed by (driver, date, item_key) with no phase, and a
   RETURN confirmation UPSERTS the same row a DEPARTURE confirmation wrote.
   Two items — the HSF shirt and the moisture meter — appear on both lists, so
   reading the departure state to draw the return checklist showed them as
   already handed back the moment the driver confirmed they HAD them that
   morning. A ticked box next to a moisture meter still in the truck is exactly
   the failure the custody tracking exists to prevent.

   The phase-correct answer lives in `readiness_events`, which is append-only
   and does carry the phase. The latest RETURN event per item is the state of
   the return, and nothing else is. */
export async function returnState(db, driverId, date) {
  const { results = [] } = await db.prepare(
    `SELECT item_key, state, note, created_at
       FROM readiness_events
      WHERE driver_id = ? AND delivery_date = ? AND phase = 'RETURN'
      ORDER BY created_at ASC`
  ).bind(driverId, date).all();

  const latest = new Map();
  for (const r of results) latest.set(r.item_key, r);

  return RETURN_ITEMS.map((def) => {
    const row = latest.get(def.key);
    return {
      key: def.key, label: def.label,
      ownership: def.ownership, optional: !!def.optional,
      state: row ? row.state : 'PENDING',
      note: row ? row.note : null,
      confirmed_at: row && row.state === 'CONFIRMED' ? row.created_at : null
    };
  });
}

/* One confirmation, idempotent on write_key so an outbox replay is a no-op.
   Confirming an HSF_OWNED item going out opens custody in the SAME batch: the
   two facts are one fact, and letting them separate is how a moisture meter
   goes missing with a ticked box next to it. */
export function confirmStatements(db, {
  driverId, date, routeId, itemKey, state, note, actorType, actorId, writeKey, phase = 'DEPARTURE'
}) {
  const ts = nowIso();
  const def = (phase === 'RETURN' ? RETURN_ITEMS : DEPARTURE_ITEMS)
    .find((i) => i.key === itemKey);
  const ownership = def ? def.ownership : 'DRIVER_OWNED';
  /* An HSF item that comes back inside another one (the payment envelope, with the cash) keeps no custody row of its own. */
  const custody = ownership === 'HSF_OWNED' && !(def && def.custody === false);
  const statements = [];

  statements.push(db.prepare(
    `INSERT INTO driver_readiness
       (id, driver_id, delivery_date, route_id, item_key, ownership, state, note,
        confirmed_by, confirmed_at, write_key, data_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRODUCTION', ?, ?)
     ON CONFLICT (driver_id, delivery_date, item_key, data_mode) DO UPDATE SET
       state = excluded.state, note = excluded.note,
       confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at,
       route_id = COALESCE(excluded.route_id, driver_readiness.route_id),
       write_key = excluded.write_key, updated_at = excluded.updated_at
     WHERE driver_readiness.write_key IS NOT excluded.write_key`
  ).bind(newId('rdy'), driverId, date, routeId || null, itemKey, ownership,
    state, note || null, actorId || actorType,
    state === 'CONFIRMED' ? ts : null, writeKey || null, ts, ts));

  statements.push(db.prepare(
    `INSERT OR IGNORE INTO readiness_events
       (id, driver_id, delivery_date, item_key, phase, state, note,
        actor_type, actor_id, write_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(newId('rev'), driverId, date, itemKey, phase, state, note || null,
    actorType, actorId || null, writeKey || null, ts));

  if (custody) {
    if (phase === 'DEPARTURE' && state === 'CONFIRMED') {
      statements.push(db.prepare(
        `INSERT INTO equipment_custody
           (id, item_key, label, driver_id, delivery_date, state, recorded_by,
            write_key, data_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'OUT', ?, ?, 'PRODUCTION', ?, ?)
         ON CONFLICT (item_key, driver_id, delivery_date, data_mode) DO UPDATE SET
           state = 'OUT', updated_at = excluded.updated_at`
      ).bind(newId('cus'), itemKey, def ? def.label : itemKey, driverId, date,
        actorId || actorType, writeKey || null, ts, ts));
    }
    if (phase === 'RETURN') {
      statements.push(db.prepare(
        `INSERT INTO equipment_custody
           (id, item_key, label, driver_id, delivery_date, state, note, returned_at,
            recorded_by, write_key, data_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRODUCTION', ?, ?)
         ON CONFLICT (item_key, driver_id, delivery_date, data_mode) DO UPDATE SET
           state = excluded.state, note = excluded.note,
           returned_at = excluded.returned_at, updated_at = excluded.updated_at`
      ).bind(newId('cus'), itemKey, def ? def.label : itemKey, driverId, date,
        /* KEPT FOR NEXT TIME (driver-walkthrough-fixes-1, owner 2026-10-22) is NOT_APPLICABLE at the return: the item
           stays OUT with him, never MISSING. Cash he keeps for Lyle to collect is the same. */
        state === 'CONFIRMED' ? 'RETURNED' : (state === 'NOT_APPLICABLE' ? 'OUT' : 'MISSING'), note || null,
        state === 'CONFIRMED' ? ts : null, actorId || actorType, writeKey || null, ts, ts));
    }
  }

  statements.push(auditStatement(db, {
    actorType, actorId: actorId || null,
    action: phase === 'RETURN' ? 'RETURN_ITEM_RECORDED' : 'READINESS_ITEM_RECORDED',
    entityType: 'driver_readiness', entityId: driverId + '|' + date + '|' + itemKey,
    after: { state, note: note || null, phase }
  }));

  return statements;
}

/* The end-of-day board the Operator actually needs: what is still OUT, and who
   has it. Exception-first — a quiet day should be an empty list, not fourteen
   green ticks per driver. */
export async function outstandingCustody(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT c.item_key, c.label, c.driver_id, c.delivery_date, c.state, c.note,
            d.display_name AS driver_name
       FROM equipment_custody c
       LEFT JOIN drivers d ON d.id = c.driver_id
      WHERE c.state != 'RETURNED' AND c.data_mode = 'PRODUCTION'
        AND (? IS NULL OR c.delivery_date <= ?)
      ORDER BY c.delivery_date DESC, d.display_name`
  ).bind(date || null, date || null).all();
  return results.map((r) => ({
    item_key: r.item_key, label: r.label,
    driver_id: r.driver_id, driver_name: r.driver_name,
    delivery_date: r.delivery_date, state: r.state, note: r.note,
    what: r.label + ' is still with ' + (r.driver_name || 'a driver') +
      ' from ' + r.delivery_date + '.'
  }));
}
