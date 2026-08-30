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

/* items: [{ id, je }] in the order they will be delivered.
   capacity: evidenced junior-equivalents, or null for an unmeasured truck.

   Returns { loads, reloads, bands: Map(id → loadIndex), perLoad: [je…],
             oversized: [id…] }. */
export function packLoads(items, capacity) {
  const list = Array.isArray(items) ? items : [];
  const bands = new Map();
  const perLoad = [];
  const oversized = [];

  if (capacity === null || capacity === undefined || !(capacity > 0)) {
    /* UNKNOWN capacity is unknown. One band, no claim about reloads, and the
       caller is expected to say so rather than print a number. */
    for (const it of list) bands.set(it.id, 1);
    return { loads: list.length ? 1 : 0, reloads: 0, bands,
      perLoad: [list.reduce((n, i) => n + (Number(i.je) || 0), 0)],
      oversized, capacity_known: false };
  }

  let index = 0, used = 0;
  for (const it of list) {
    const je = Number(it.je) || 0;
    /* A stop that cannot fit in an empty truck can never fit. Banded on its own
       and named, so the caller can refuse rather than pretend. */
    if (je > capacity + 0.0001) oversized.push(it.id);

    if (used > 0 && used + je > capacity + 0.0001) {
      perLoad[index] = used;
      index += 1;
      used = 0;
    }
    if (index === 0 && used === 0 && perLoad.length === 0) index = 0;
    used += je;
    bands.set(it.id, index + 1);
  }
  if (list.length) perLoad[index] = used;

  const loads = list.length ? index + 1 : 0;
  return { loads, reloads: Math.max(0, loads - 1), bands, perLoad, oversized,
    capacity_known: true };
}

/* The number a screen shows. Same walk, no allocation of the map. */
export function loadCountFor(items, capacity) {
  return packLoads(items, capacity).loads;
}
