/* WHAT IS PHYSICALLY IN THE TRUCK RIGHT NOW (5.0H.57, Parts 10-18).
 *
 * TRUCK CAPACITY IS NOT INVENTORY, and until this file existed HSF had no way
 * to say so. A Silverado holds 1.75 Junior-equivalents. That is a fact about
 * the bed. It says nothing whatever about whether there are 1.75
 * Junior-equivalents in it at half past eleven, and the difference is the
 * difference between a driver who can take a late order from where he stands
 * and a driver who is sent to a customer with an empty bed.
 *
 * THE TEMPTING WRONG ANSWER, written down so nobody reaches for it later:
 *
 *     spare = truck capacity − wood still owed to planned customers
 *
 * That number is available, cheap, and false. It assumes the truck was filled
 * to the brim, and HSF does not load that way — a driver with three Juniors to
 * deliver loads three Juniors. Planning a fourth customer against that formula
 * invents wood that is not there, and the person who finds out is the customer.
 *
 * SO INVENTORY IS DERIVED FROM EVENTS, NOT FROM ARITHMETIC ABOUT CAPACITY:
 *
 *   + what actually left the barn      frozen in the LEFT_BARN event, because
 *                                      the route rows you would otherwise read
 *                                      are the very rows a mid-day repair edits
 *   − what was actually delivered      the final delivered composition, after
 *                                      corrections, not the planned one
 *   = what is still in the truck
 *
 * AND THE WOOD DOES NOT MOVE WHEN THE SOFTWARE CHANGES ITS MIND.
 *
 * This is the rule that makes the whole thing safe. If Conrad left the barn
 * carrying wood for A, B and C, and a repair gives C to Colby, the wood for C
 * is still in CONRAD'S truck. Nothing about reassigning a customer moves a
 * single stick. So inventory follows the LOAD EVENT, never the current
 * assignment — and a repair that hands somebody a customer must check that the
 * driver taking them has, or can get, the wood.
 *
 * WHAT COUNTS AS SPARE. Wood in the truck that is not owed to a customer this
 * driver is still going to serve. It arises honestly in three ways:
 *
 *   a customer cancelled          their wood is still aboard
 *   a customer downsized          the difference is still aboard
 *   a customer was reassigned     their wood is still aboard (see above)
 *
 * and one way that has to be asked for, because no event implies it: a driver
 * deliberately loaded extra. That is recorded as its own event when it happens
 * and is otherwise absent — never assumed, and never inferred from the bed.
 *
 * UNKNOWN IS NOT ZERO AND IT IS NOT FULL. A truck that left before this pass
 * shipped has no frozen composition, so its contents are UNKNOWN. A repair may
 * not spend unknown wood, and may not refuse a reload on the strength of it
 * either.
 */


/* Package composition is stored as JSON on the load event; these are the shapes
   it can take, kept in one place so a reader and a writer cannot disagree. */
function parseComposition(json) {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    if (!v || !Array.isArray(v.lines)) return null;
    return v;
  } catch { return null; }
}

/**
 * Build the composition snapshot that gets frozen onto a LEFT_BARN event.
 *
 * Called at the moment the truck pulls away, from the route as it stands THEN.
 * Deliberately a photograph: it is never recomputed, because the route it was
 * taken from is exactly what a mid-day repair rewrites.
 */
export function compositionSnapshot(stops) {
  const lines = [];
  let je = 0;
  for (const s of stops || []) {
    const items = Array.isArray(s.items) && s.items.length ? s.items : null;
    const stopJe = s.load_je === null || s.load_je === undefined ? null : Number(s.load_je);
    lines.push({
      order_id: s.order_id,
      customer_name: s.customer_name || null,
      je: Number.isFinite(stopJe) ? stopJe : null,
      items: items ? items.map((i) => ({
        package: i.package, quantity: Number(i.quantity) || 1,
        custom_pieces: i.custom_pieces === undefined ? null : i.custom_pieces
      })) : null
    });
    if (Number.isFinite(stopJe)) je += stopJe;
  }
  return { lines, je: Math.round(je * 100) / 100, frozen_at: new Date().toISOString() };
}

/**
 * The composition JSON frozen onto a LEFT_BARN event for one load, read from the
 * route as it stands at this moment. Null when it cannot be read: a snapshot is
 * a bonus and the departure is the record, so a driver leaving the barn is never
 * blocked by it and the inventory reads back as UNKNOWN.
 *
 * One reader for both writers of LEFT_BARN: the load flow (/api/driver/load) and
 * the GO of a one-load day (/api/driver/readiness, PL-2).
 */
/* The note on the LOAD_STARTED / LEFT_BARN pair that GO writes on a one-load day. That LOAD_STARTED marks the
   departure, not the driver beginning to load, so anything measuring time at the barn must skip it. */
export const GO_INFERRED_LOAD_NOTE = 'Recorded from GO: a one-load day has no separate load step';

export async function leftBarnCompositionJson(db, routeId, loadIndex) {
  try {
    const { results: lines = [] } = await db.prepare(
      `SELECT s.order_id, s.load_je, o.customer_name
         FROM route_stops s JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ? AND s.load_index = ?
          AND UPPER(s.status) NOT IN ('CANCELED')
        ORDER BY s.stop_sequence`
    ).bind(routeId, loadIndex).all();

    const items = new Map();
    const ids = lines.map((l) => l.order_id);
    for (let i = 0; i < ids.length; i += 80) {
      const slice = ids.slice(i, i + 80);
      const q = slice.map(() => '?').join(',');
      const { results: rows = [] } = await db.prepare(
        `SELECT order_id, package, quantity, custom_pieces FROM order_items
          WHERE order_id IN (${q}) ORDER BY order_id, seq`
      ).bind(...slice).all();
      for (const r of rows) {
        if (!items.has(r.order_id)) items.set(r.order_id, []);
        items.get(r.order_id).push(r);
      }
    }
    return JSON.stringify(compositionSnapshot(
      lines.map((l) => ({ ...l, items: items.get(l.order_id) || null }))));
  } catch (e) {
    return null;
  }
}

/**
 * What is on every truck on this day, and what of it is spare.
 *
 * Returns Map(driver_id → {
 *   known, truck_id, load_index,
 *   left_with_je, delivered_je, aboard_je,
 *   committed_je, spare_je,
 *   spare_sources, why
 * })
 *
 * `known: false` means the honest answer is UNKNOWN — a load that left before
 * compositions were frozen, or a driver who has not departed. Callers must not
 * read a null `spare_je` as zero.
 */
export async function onboardInventory(db, date, { std = null } = {}) {
  const out = new Map();

  /* ---- WHAT LEFT, per driver, most recent load first ---- */
  const { results: loads = [] } = await db.prepare(
    `SELECT driver_id, route_id, load_index, planned_je, composition_json,
            truck_id, created_at
       FROM route_load_events
      WHERE delivery_date = ? AND event = 'LEFT_BARN'
      ORDER BY driver_id, load_index DESC, created_at DESC`
  ).bind(date).all().catch(() => ({ results: [] }));

  /* ---- WOOD DELIBERATELY LOADED SPARE, when somebody said so ---- */
  /* WHERE THE WOOD IS NOW (5.0H.59, Phase 2A).

     `route_load_events.truck_id` is the truck the load was LOADED into, and it
     is never rewritten: the table is append-only by trigger, and that column is
     what capacity learning is attributed by. A load that fitted the Frontier
     proves nothing about the Silverado and must go on saying Frontier.

     A driver who physically moves the remaining wood into another truck is a
     SEPARATE fact, in `truck_switches`. The two are read together here, so the
     question "can he serve this customer from what is on board right now" gets
     the truck the wood is in today without any history being altered. */
  const { results: switched = [] } = await db.prepare(
    `SELECT driver_id, to_truck_id, from_truck_id, switched_at
       FROM truck_switches
      WHERE delivery_date = ? AND wood = 'TRANSFERRED' AND practice_session_id IS NULL
      ORDER BY driver_id, switched_at`
  ).bind(date).all().catch(() => ({ results: [] }));
  const movedTo = new Map();
  for (const sw of switched) movedTo.set(sw.driver_id, sw.to_truck_id);
  for (const l of loads) {
    const to = movedTo.get(l.driver_id);
    if (to) l.truck_id = to;
  }

  const declaredExtra = new Map();
  {
    const { results = [] } = await db.prepare(
      `SELECT driver_id, load_index, planned_je AS je, note, created_at
         FROM route_load_events
        WHERE delivery_date = ? AND event = 'EXTRA_WOOD_ABOARD'
        ORDER BY created_at`
    ).bind(date).all().catch(() => ({ results: [] }));
    for (const r of results) {
      const key = r.driver_id + ':' + r.load_index;
      /* Latest statement wins: a driver who corrects himself is correcting
         himself, not adding a second pile of wood. */
      declaredExtra.set(key, { je: Number(r.je) || 0, note: r.note || null, at: r.created_at });
    }
  }

  /* ---- WHAT HAS ACTUALLY BEEN DELIVERED, and what was cancelled ---- */
  const { results: stopRows = [] } = await db.prepare(
    `SELECT s.id AS stop_id, s.order_id, s.status, s.load_je, s.load_index,
            r.driver_id, o.customer_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'`
  ).bind(date).all().catch(() => ({ results: [] }));

  const stopState = new Map();
  for (const s of stopRows) {
    stopState.set(s.order_id, {
      status: String(s.status || '').toUpperCase(),
      je: s.load_je === null || s.load_je === undefined ? null : Number(s.load_je),
      driver_id: s.driver_id,
      customer_name: s.customer_name
    });
  }

  /* One entry per driver, from their most recent departed load. A driver on
     load 2 is carrying load 2; load 1 is history. */
  const seen = new Set();
  for (const l of loads) {
    if (seen.has(l.driver_id)) continue;
    seen.add(l.driver_id);

    const comp = parseComposition(l.composition_json);
    const leftJe = comp && Number.isFinite(comp.je) ? comp.je
      : (l.planned_je === null || l.planned_je === undefined ? null : Number(l.planned_je));

    /* WITHOUT A FROZEN COMPOSITION THERE IS NO HONEST ANSWER. `planned_je` says
       how much left, which is enough to know the truck is not empty and not
       enough to know what is still in it — because "what has been delivered
       since" has to be matched against WHICH customers were aboard, and that is
       precisely what the composition holds. */
    if (!comp) {
      out.set(l.driver_id, {
        known: false, truck_id: l.truck_id || null, load_index: Number(l.load_index),
        left_with_je: leftJe, delivered_je: null, aboard_je: null,
        committed_je: null, spare_je: null, spare_sources: [],
        why: leftJe === null
          ? 'This load left before the app recorded what was on it.'
          : 'This load left with about ' + leftJe + ' Junior-equivalents, but the app ' +
            'did not record which customers, so what is left aboard cannot be worked out.'
      });
      continue;
    }

    let deliveredJe = 0, committedJe = 0;
    const spareSources = [];

    for (const line of comp.lines) {
      const st = stopState.get(line.order_id);
      const lineJe = Number.isFinite(line.je) ? line.je : 0;

      if (!st) {
        /* On the truck, and no longer on this day's route at all — removed
           from the day after departure. The wood did not leave with them. */
        spareSources.push({ kind: 'REMOVED', order_id: line.order_id,
          who: line.customer_name, je: lineJe });
        continue;
      }
      if (st.status === 'COMPLETE') { deliveredJe += lineJe; continue; }
      if (st.status === 'CANCELED') {
        /* THE CANCELLATION CASE. Their wood is in the truck and nobody is
           getting it. That is real spare wood and the software should say so. */
        spareSources.push({ kind: 'CANCELLED', order_id: line.order_id,
          who: st.customer_name || line.customer_name, je: lineJe });
        continue;
      }
      if (st.driver_id !== l.driver_id) {
        /* THE CUSTODY CASE, and the one that makes this file necessary.
           A repair moved this customer to somebody else. Their wood did not
           go with them — it is still in THIS truck. */
        spareSources.push({ kind: 'REASSIGNED_AWAY', order_id: line.order_id,
          who: st.customer_name || line.customer_name, je: lineJe,
          now_with: st.driver_id });
        continue;
      }
      /* DOWNSIZE. Still this driver's customer, but the order shrank after the
         truck was loaded; the difference is aboard and spare. */
      if (st.je !== null && st.je < lineJe - 1e-9) {
        committedJe += st.je;
        spareSources.push({ kind: 'DOWNSIZED', order_id: line.order_id,
          who: st.customer_name || line.customer_name, je: Math.round((lineJe - st.je) * 100) / 100 });
        continue;
      }
      committedJe += lineJe;
    }

    const extra = declaredExtra.get(l.driver_id + ':' + l.load_index);
    if (extra && extra.je > 0) {
      spareSources.push({ kind: 'DECLARED', je: extra.je, note: extra.note });
    }

    const aboard = Math.round((leftJe - deliveredJe) * 100) / 100;
    const spare = Math.round(
      (spareSources.reduce((n, x) => n + (Number(x.je) || 0), 0)) * 100) / 100;

    out.set(l.driver_id, {
      known: true,
      truck_id: l.truck_id || null,
      load_index: Number(l.load_index),
      left_with_je: Math.round(leftJe * 100) / 100,
      delivered_je: Math.round(deliveredJe * 100) / 100,
      aboard_je: aboard,
      committed_je: Math.round(committedJe * 100) / 100,
      spare_je: spare,
      spare_sources: spareSources,
      why: spare > 0
        ? spareWords(spareSources, spare)
        : 'Everything still on the truck is owed to a customer on this route.'
    });
  }

  /* A DRIVER WHO HAS NOT LEFT THE BARN HAS NOTHING ABOARD, and that is
     knowledge rather than absence — a reload is simply loading. */
  const { results: routed = [] } = await db.prepare(
    `SELECT DISTINCT r.driver_id FROM routes r
      WHERE r.route_date = ? AND r.status = 'APPROVED'`
  ).bind(date).all().catch(() => ({ results: [] }));
  for (const r of routed) {
    if (out.has(r.driver_id)) continue;
    out.set(r.driver_id, {
      known: true, truck_id: null, load_index: 0,
      left_with_je: 0, delivered_je: 0, aboard_je: 0,
      committed_je: 0, spare_je: 0, spare_sources: [],
      at_barn: true,
      why: 'Has not left the barn — the truck is loaded for whatever the day needs.'
    });
  }
  return out;
}

function spareWords(sources, spare) {
  const bits = [];
  const by = (kind) => sources.filter((s) => s.kind === kind);
  const names = (list) => list.map((s) => s.who).filter(Boolean).join(' and ');
  if (by('CANCELLED').length) bits.push(names(by('CANCELLED')) + ' cancelled');
  if (by('REASSIGNED_AWAY').length) bits.push(names(by('REASSIGNED_AWAY')) + ' moved to another driver');
  if (by('DOWNSIZED').length) bits.push(names(by('DOWNSIZED')) + ' ordered less');
  if (by('REMOVED').length) bits.push(names(by('REMOVED')) + ' came off the day');
  if (by('DECLARED').length) bits.push('extra was loaded on purpose');
  return spare + ' Junior-equivalents spare on the truck — ' +
    (bits.length ? bits.join(', ') : 'wood aboard with nobody to give it to') + '.';
}

/**
 * Can this driver serve this much wood from what is already aboard?
 *
 * Answers with a reason either way, because the reason is what a person reads
 * when the answer is no. `null` inventory (UNKNOWN) is never a yes.
 */
export function canServeFromOnboard(inv, needJe, { currentTruck = null } = {}) {
  const need = Number(needJe);
  if (!Number.isFinite(need) || need <= 0) {
    return { ok: false, why: 'That order has no size the app can read.' };
  }
  if (!inv) return { ok: false, unknown: true, why: 'Nothing is known about this truck.' };
  if (!inv.known) return { ok: false, unknown: true, why: inv.why };

  /* THE WOOD IS IN THE TRUCK IT WAS LOADED INTO (5.0H.57, Part 47).
   *
   * A driver may swap trucks in the middle of a day — Lowell starts in his
   * Frontier and finishes in his father's Silverado — and the day's chosen
   * truck changes when he does. What does NOT change is where the wood is.
   * Half a load still in the Frontier is in the Frontier, parked at the barn,
   * and it does not become available to the Silverado because the software
   * changed its mind about which truck he is driving.
   *
   * This is the same rule as reassignment: moving a customer moves no wood, and
   * moving a DRIVER moves no wood either. Without this check the inventory
   * would be read against the wrong vehicle and a late order would be served
   * from a bed that is empty. */
  if (currentTruck && inv.truck_id && String(currentTruck.id) !== String(inv.truck_id)) {
    return {
      ok: false, wrong_truck: true,
      why: 'That wood is in the other truck. It was loaded into a different vehicle ' +
        'and swapping trucks does not move it — it has to be transferred or reloaded.'
    };
  }
  if (inv.at_barn) {
    return { ok: false, at_barn: true,
      why: 'Still at the barn — this would be loaded, not taken from the truck.' };
  }
  if (inv.spare_je === null || inv.spare_je === undefined) {
    return { ok: false, unknown: true, why: 'What is spare on this truck is not known.' };
  }
  if (inv.spare_je + 1e-9 < need) {
    return { ok: false,
      why: inv.spare_je <= 0
        ? 'Everything on that truck is already owed to a customer.'
        : 'Only ' + inv.spare_je + ' Junior-equivalents are spare and this needs ' + need + '.' };
  }
  return { ok: true, spare_after: Math.round((inv.spare_je - need) * 100) / 100,
    why: 'There is ' + inv.spare_je + ' spare on the truck; this needs ' + need + '.' };
}
