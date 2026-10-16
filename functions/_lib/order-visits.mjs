/* ONE ORDER, SEVERAL TRIPS BY THE SAME DRIVER (order-split-trips-1, 2026-10-16).
 *
 * Saturday 10/17: Raymond and Christopher each ordered three Juniors, and the only driver's truck
 * carries 2.24. Neither order fits the truck in one trip, so the planner left both unassigned and
 * approval refused them by name (ORDER_LARGER_THAN_TRUCK). The owner's answer: the same driver brings
 * it in two trips — "try to split the order so it is ready for more stuff like this in the future."
 *
 * THE RULES, all in this file so every reader means the same thing:
 *
 *   1. An order is split ONLY when it does not fit the biggest truck driving that day in one load.
 *      An order that fits some truck stays one stop, exactly as before.
 *   2. It is divided into PORTIONS of whole packages (a Junior is never cut in half). Each portion fits
 *      that biggest truck. An order with a CUSTOM line is not split: its price comes from the count
 *      the driver takes at the door, and that count is for the whole order.
 *   3. ONE WORKER PER ORDER (owner, 10/14). Every portion goes to the same driver, on consecutive or
 *      later trips of his day — never to two drivers. The planner enforces it, approval refuses
 *      anything else, and migration 0103's trigger refuses it in the database.
 *   4. PAYMENT ONCE, ON THE LAST TRIP. Earlier visits are frozen at $0 with NO_PAYMENT_DUE and say
 *      "payment on the last trip". The order is the unit of money: one revenue line, one amount.
 *   5. A PROMISED TIME is kept by the order's first portion (portion 1, the biggest). The later trips
 *      cannot finish inside a "before 10" window by construction, and the customer is told the times
 *      of every trip the night before.
 *
 * A portion is identified on the planner by `<order id>#v<k>` (k = portion key, 1..n). The key is a
 * label for WHICH wood, not WHEN: the visit's place in the driver's day (visit_index, "trip 1 of 2")
 * is decided by the route order after the plan is made. */

export const VISIT_SEP = '#v';

/* The planner id of one portion. */
export function visitId(orderId, key) { return String(orderId) + VISIT_SEP + Number(key); }

/* `ord_x#v2` -> { orderId: 'ord_x', key: 2 }; anything else -> { orderId: id, key: null }. */
export function parseVisitId(id) {
  const s = String(id || '');
  const at = s.lastIndexOf(VISIT_SEP);
  if (at > 0) {
    const k = Number(s.slice(at + VISIT_SEP.length));
    if (Number.isInteger(k) && k > 0) return { orderId: s.slice(0, at), key: k };
  }
  return { orderId: s, key: null };
}

const EPS = 1e-6;

/* Divide an order's item lines into truckload portions.
 *
 *   lines       [{ package, quantity, custom_pieces }]  the order's canonical item lines
 *   capacityJe  the biggest truck driving the day, in Junior-equivalents
 *   jeOf(pkg, customPieces)  Junior-equivalents of ONE unit (the planner's own juniorEquivalent)
 *   piecesPerJe the active Junior piece count (210); kept for callers, unused while CUSTOM is never split
 *
 * Returns null when the order fits in one load (nothing to split), or
 *   { ok: false, reason: 'UNIT_TOO_BIG' } when a single indivisible package is bigger than the truck,
 *   { ok: true, portions: [{ key, je, items: [{ package, quantity, custom_pieces }] }] } otherwise,
 * portions biggest first (key 1 = biggest), every portion within capacity. */
export function planVisits(lines, capacityJe, { jeOf, piecesPerJe = 210 } = {}) {
  const cap = Number(capacityJe);
  if (!(cap > 0) || !Array.isArray(lines) || !lines.length || typeof jeOf !== 'function') return null;
  const units = [];
  for (const line of lines) {
    const pkg = String((line && line.package) || '').toUpperCase();
    const qty = Math.max(1, Math.round(Number(line && line.quantity) || 1));
    if (pkg === 'CUSTOM') {
      /* NOT SPLIT: a CUSTOM line is priced from the count the driver takes at the door, and that
         count belongs to the whole order. Dividing it across trips would price the order from one
         trip's count. Left as before: one stop, refused by name if no truck can carry it. */
      return { ok: false, reason: 'CUSTOM_COUNTED_AT_DOOR' };
    } else {
      const je = Number(jeOf(pkg, null)) || 0;
      for (let i = 0; i < qty; i++) units.push({ package: pkg, pieces: null, je });
    }
  }
  const total = units.reduce((n, u) => n + u.je, 0);
  if (total <= cap + EPS) return null;
  if (units.some((u) => u.je > cap + EPS)) return { ok: false, reason: 'UNIT_TOO_BIG' };

  /* First fit, biggest first: the fewest trips for whole packages. */
  units.sort((a, b) => b.je - a.je);
  const bins = [];
  for (const u of units) {
    const bin = bins.find((b) => b.je + u.je <= cap + EPS);
    if (bin) { bin.units.push(u); bin.je += u.je; } else bins.push({ je: u.je, units: [u] });
  }
  /* Two portions that would fit together are one trip, not two. */
  for (let merged = true; merged;) {
    merged = false;
    bins.sort((a, b) => a.je - b.je);
    if (bins.length > 1 && bins[0].je + bins[1].je <= cap + EPS) {
      bins[1].units.push(...bins[0].units); bins[1].je += bins[0].je; bins.shift(); merged = true;
    }
  }
  bins.sort((a, b) => b.je - a.je);
  if (bins.length < 2) return null;

  /* Back to item lines, in the order the customer's lines were written. */
  const order = lines.map((l) => String((l && l.package) || '').toUpperCase());
  return {
    ok: true,
    portions: bins.map((b, i) => {
      const byPkg = new Map();
      for (const u of b.units) {
        const cur = byPkg.get(u.package) || { package: u.package, quantity: 0, custom_pieces: null };
        if (u.package === 'CUSTOM') { cur.quantity = 1; cur.custom_pieces = (cur.custom_pieces || 0) + u.pieces; }
        else cur.quantity += 1;
        byPkg.set(u.package, cur);
      }
      const items = [...byPkg.values()].sort((x, y) => order.indexOf(x.package) - order.indexOf(y.package));
      return { key: i + 1, je: Math.round(b.je * 1000) / 1000, items };
    })
  };
}

/* "TRIP 1 OF 2" — the words every screen uses for a visit, in one place. */
export function visitWords(visit) {
  if (!visit || !(Number(visit.count) > 1)) return '';
  return 'Trip ' + Number(visit.index) + ' of ' + Number(visit.count);
}

/* After the route order is known: number each order's portions by when the driver gets there, and
   mark the last one. `stops` is one driver's stops in delivery order; each split stop carries
   `visit: { key, count, ... }`. Mutates and returns the visit objects. */
export function numberVisits(stops) {
  const seen = new Map();
  for (const st of stops || []) {
    if (!st || !st.visit) continue;
    const n = (seen.get(st.order_id) || 0) + 1;
    seen.set(st.order_id, n);
    st.visit.index = n;
  }
  for (const st of stops || []) {
    if (!st || !st.visit) continue;
    st.visit.final = st.visit.index === Number(st.visit.count);
  }
  return stops;
}
