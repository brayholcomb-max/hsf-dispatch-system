/* ONE ANSWER TO "HOW MANY TRUCKLOADS IS THIS DAY" (5.0H.19).

   There were three, and they disagreed.

   The assignment board and the Operator's summary computed
   `ceil(total junior-equivalents / capacity)`. The commit walks the stops in
   order and starts a new load when the next customer will not fit. Those are
   not the same function, because wood does not divide: a truck holding 3 and
   three customers of 2 each is `ceil(6/3) = 2` by division and 3 by loading —
   2 fits, then 2 more does not fit beside it, so each customer gets their own
   trip. The Operator's screen said "one barn reload" and the driver's phone got
   two, on the same approved day.

   `packLoads` is that walk, and it is now the only implementation. Whatever it
   returns is what the header says, what the card says, and what is written to
   `route_stops.load_index` at commit.

   It also refuses the case division hides entirely: a SINGLE stop bigger than
   the whole truck. Division reports a comfortable load count for it; loading it
   is impossible, and a plan that approves an impossible load is worse than a
   plan that refuses. */

import { repairFinalLoad, deriveBarnEvents, countFits } from './optimizer/vendor/optimizer/count.ts';

/* items: [{ id, je, pieces? }] in the order they will be delivered.
   capacity: evidenced junior-equivalents, or null for an unmeasured truck.

   Returns { loads, reloads, bands: Map(id → loadIndex), perLoad: [je…],
             oversized: [id…], barnEvents: [...], countTargetFits }.

   5.0H.81E: the walk is followed by the same final-load repair the solver uses
   (count.ts), so a final load always holds its own COUNT target, and the barn
   events (COUNT / NO COUNT, target, inventory) come from that one derivation. */
export function packLoads(items, capacity) {
  const list = Array.isArray(items) ? items : [];
  /* A BREAK IN THE DAY (schedule-calendar-1): an item marked `breakBefore` starts a new load after a two-window
     driver's gap. The truck comes home before the break, so no load ever spans it: each part is packed on its
     own (the same walk and final-load repair) and the bands continue across. Absent on every ordinary day. */
  const cut = list.findIndex((it, i) => i > 0 && it && it.breakBefore);
  if (cut > 0) {
    const a = packLoads(list.slice(0, cut), capacity);
    const b = packLoads(list.slice(cut), capacity);
    const bands = new Map(a.bands);
    for (const [id, n] of b.bands) bands.set(id, n + a.loads);
    const loads = a.loads + b.loads;
    return { loads, reloads: Math.max(0, loads - 1), bands, perLoad: [...a.perLoad, ...b.perLoad],
      oversized: [...a.oversized, ...b.oversized], capacity_known: a.capacity_known && b.capacity_known,
      barnEvents: [...(a.barnEvents || []), ...(b.barnEvents || []).map((e) => ({ ...e, load_index: (Number(e.load_index) || 1) + a.loads }))],
      countTargetFits: a.countTargetFits && b.countTargetFits, breakAt: a.loads + 1 };
  }
  const bands = new Map();
  const oversized = [];
  const band = (it) => ({ id: it.id, je: Number(it.je) || 0,
    pieces: it.pieces === undefined ? null : it.pieces });

  if (capacity === null || capacity === undefined || !(capacity > 0)) {
    /* UNKNOWN capacity is unknown. One band, no claim about reloads, and the
       caller is expected to say so rather than print a number. */
    for (const it of list) bands.set(it.id, 1);
    const one = list.length ? [list.map(band)] : [];
    return { loads: list.length ? 1 : 0, reloads: 0, bands,
      perLoad: [list.reduce((n, i) => n + (Number(i.je) || 0), 0)],
      oversized, capacity_known: false,
      barnEvents: deriveBarnEvents(one, null), countTargetFits: false };
  }

  const walked = [];
  let current = [], used = 0;
  for (const it of list) {
    const je = Number(it.je) || 0;
    /* A stop that cannot fit in an empty truck can never fit. Banded on its own
       and named, so the caller can refuse rather than pretend. */
    if (je > capacity + 0.0001) oversized.push(it.id);

    if (used > 0 && used + je > capacity + 0.0001) {
      walked.push(current);
      current = [];
      used = 0;
    }
    used += je;
    current.push(band(it));
  }
  if (current.length) walked.push(current);

  const repaired = repairFinalLoad(walked, capacity);
  const perLoad = repaired.map((l) => l.reduce((n, it) => n + it.je, 0));
  repaired.forEach((l, i) => { for (const it of l) bands.set(it.id, i + 1); });
  const loads = repaired.length;
  return { loads, reloads: Math.max(0, loads - 1), bands, perLoad, oversized,
    capacity_known: true,
    barnEvents: deriveBarnEvents(repaired, capacity),
    countTargetFits: !loads || countFits(repaired[loads - 1], capacity) };
}

/* The number a screen shows. Same walk, no allocation of the map. */
export function loadCountFor(items, capacity) {
  return packLoads(items, capacity).loads;
}
