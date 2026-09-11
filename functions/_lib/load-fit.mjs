/* WILL THESE DELIVERIES ACTUALLY FIT IN THE TRUCK? (5.0H.80)
 *
 * The owner looked at a planned first load — a 220-piece make-good and a
 * Junior, which the model scores at 2.048 junior-equivalents against a 2.65 JE
 * truck — and said he found it hard to believe both would go on. The model
 * said "fits" with 0.6 JE to spare, and the screen printed "2 of 2.7 Juniors ·
 * 0.6 left" as though that were a measurement.
 *
 * IT IS NOT A MEASUREMENT. That 2.65 is `capacity_evidence = MODEL_ESTIMATE`:
 * a published cargo-box volume divided by a physical Junior derived from one
 * described load and a generic forestry conversion. It is the best guess HSF
 * has, and the owner has stood next to the truck.
 *
 * So this file holds two ideas and keeps them apart:
 *
 *   THE ENGINE'S ESTIMATE — junior-equivalents, which the optimizer needs.
 *   THE PHYSICAL TRUTH — pieces of wood, which the person loading needs, and
 *   which is what the Operator screen leads with.
 *
 * And it records the one thing the model cannot know: what the owner says
 * about a specific combination of deliveries on a specific truck. That is an
 * OPERATOR_PRECHECK, not an observation of the truck's size, and it is stored
 * as a judgement about THAT COMBINATION so that nothing here can be mistaken
 * for a new measured capacity. See PHASE 4 of the directive: "2.048 did not
 * fit" does not prove the truck holds 2.047.
 */

export const FITS = 'FITS';
export const DOES_NOT_FIT = 'DOES_NOT_FIT';
export const OPERATOR_PRECHECK = 'OPERATOR_PRECHECK';
export const FIELD_OBSERVED = 'FIELD_OBSERVED';

/* The identity of a combination is the SET of orders riding together, in a
   stable order, so the same two deliveries key the same way whichever order
   the planner happens to put them in. */
export function comboKey(orderIds) {
  return Array.from(new Set((orderIds || []).map((x) => String(x || '').trim()).filter(Boolean)))
    .sort().join('|');
}

/* Every live decision for a day. Unreadable (an older database without the
   table) is an empty list: the day still plans, and nothing claims a decision
   was made. */
export async function loadFitDecisions(db, date) {
  try {
    const { results = [] } = await db.prepare(
      `SELECT id, delivery_date, driver_id, truck_id, verdict, source, order_ids_json,
              combo_key, je_total, capacity_je, capacity_evidence, contents_json,
              decided_by, created_at
         FROM load_fit_decisions
        WHERE delivery_date = ? AND removed_at IS NULL
        ORDER BY created_at`).bind(date).all();
    return results.map((r) => ({
      ...r,
      order_ids: parseJson(r.order_ids_json, []),
      contents: parseJson(r.contents_json, [])
    }));
  } catch { return []; }
}

function parseJson(text, fallback) {
  try { const v = JSON.parse(text || ''); return v === null || v === undefined ? fallback : v; }
  catch { return fallback; }
}

/* THE CONSTRAINT THE PLANNER GETS. A rejected combination becomes the narrow
   physical fact the optimizer can act on: these two deliveries may not be on
   the truck at the same time. Nothing about capacity, nothing about order. */
export function separationsFrom(decisions) {
  const pairs = [];
  const seen = new Set();
  for (const d of (decisions || [])) {
    if (String(d.verdict) !== DOES_NOT_FIT) continue;
    const ids = Array.from(new Set((d.order_ids || []).map(String))).sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = ids[i] + '|' + ids[j];
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ orderIdA: ids[i], orderIdB: ids[j] });
      }
    }
  }
  return pairs;
}

/* WHAT A REFUSAL PROVES ABOUT SIZE (5.0H.80, Phase 4).
 *
 * Not a new truck capacity. A load of 2.048 junior-equivalents that the owner
 * says will not go on tells HSF one thing: not that much wood, with those
 * deliveries aboard, on this truck today. So each delivery in the refused load
 * carries a ceiling strictly below the amount that was refused, and loads those
 * deliveries are not on are untouched.
 *
 * Without this, separating the two customers would simply swap an equivalent
 * Junior into the same pile of wood and call it a different answer.
 */
export const PLANNING_QUANTUM_JE = 0.05;

export function capsFrom(decisions) {
  const byOrder = new Map();
  for (const d of (decisions || [])) {
    if (String(d.verdict) !== DOES_NOT_FIT) continue;
    const total = Number(d.je_total);
    if (!Number.isFinite(total) || total <= 0) continue;
    /* STRICTLY BELOW WHAT WAS REFUSED, by the same 0.05-Junior step the truck
       evidence model uses — and by a margin, because the refused total is a
       rounded display number and a hair under it is the same pile of wood. */
    const ceiling = total - PLANNING_QUANTUM_JE;
    if (!(ceiling > 0)) continue;
    /* THE DELIVERY THE OWNER WAS LOOKING AT. A refusal is about the bulky load,
       so the ceiling follows the biggest delivery in it rather than shrinking
       every ordinary customer who happened to be on the same trip. With no
       contents recorded, every delivery in the refused set carries it — the
       conservative reading when HSF does not know which one was the problem. */
    const contents = Array.isArray(d.contents) ? d.contents : [];
    const anchor = contents.reduce((worst, c) =>
      (!worst || Number(c.junior_equivalent || 0) > Number(worst.junior_equivalent || 0)) ? c : worst,
      null);
    const ids = anchor && anchor.order_id ? [String(anchor.order_id)]
      : (d.order_ids || []).map(String);
    for (const key of ids) {
      const had = byOrder.get(key);
      if (had === undefined || ceiling < had) byOrder.set(key, ceiling);
    }
  }
  return Array.from(byOrder.entries())
    .map(([orderId, maxJuniorEquivalents]) => ({ orderId, maxJuniorEquivalents }));
}

/* The decision about exactly this set of deliveries, if one has been made. A
   decision about a DIFFERENT combination says nothing about this one. */
export function decisionFor(decisions, orderIds) {
  const key = comboKey(orderIds);
  if (!key) return null;
  return (decisions || []).find((d) => String(d.combo_key) === key) || null;
}

/* ---------------------------------------------------------------------------
   PHYSICAL CONTENTS — pieces of wood, not engine units
   --------------------------------------------------------------------------- */

/* How many pieces this delivery is, from the item lines that are the authority
   for everything else HSF says about an order. Unknown stays null: a piece
   count nobody can derive is not printed as a zero. */
export function piecesFor(order, standards) {
  const counts = packageCounts(standards);
  const lines = Array.isArray(order && order.items) && order.items.length
    ? order.items
    : [{ package: order && order.package, quantity: 1,
         custom_pieces: order && order.custom_pieces }];
  let total = 0, known = false;
  for (const it of lines) {
    const key = String((it && it.package) || '').toUpperCase();
    const qty = Number(it && it.quantity) || 1;
    const each = key === 'CUSTOM'
      ? (Number(it && it.custom_pieces) || null)
      : (counts[key] === undefined ? null : counts[key]);
    if (each === null) continue;
    total += each * qty;
    known = true;
  }
  return known ? total : null;
}

function packageCounts(standards) {
  const out = {};
  const p = (standards && standards.packages) || {};
  if (Array.isArray(p)) {
    for (const row of p) if (row && row.key) out[String(row.key).toUpperCase()] = Number(row.count) || null;
  } else {
    for (const k of Object.keys(p)) {
      const row = p[k];
      out[String(k).toUpperCase()] = Number(row && (row.count !== undefined ? row.count : row)) || null;
    }
  }
  return out;
}

/* WHAT GOES ON THE TRUCK, IN WORDS A PERSON LOADING IT USES. The package words
   HSF already says everywhere, with the piece count beside them — because "1×
   Custom" is not something anybody can carry, and "220 pieces" is. */
export function physicalWords(order, standards, packageLabel) {
  const pieces = piecesFor(order, standards);
  const label = String(packageLabel || '').trim();
  const isCustomOnly = /^\d+×?\s*Custom/i.test(label) ||
    String((order && order.package) || '').toUpperCase() === 'CUSTOM';
  if (pieces === null) return label || null;
  /* A custom order IS its piece count; saying "1× Custom (220 pieces)" twice
     over is the duplication the owner called out on the stop rows. */
  if (isCustomOnly) return pieces + ' pieces';
  return label ? label + ' · ' + pieces + ' pieces' : pieces + ' pieces';
}

/* ---------------------------------------------------------------------------
   WHEN A PERSON SHOULD LOOK
   --------------------------------------------------------------------------- */

/* A load only asks the owner anything when his judgement could actually change
   it: more than one delivery riding together, on a capacity nobody has
   measured, with no decision recorded about this exact combination. An
   OBSERVED truck carrying one delivery is not a question, and a checklist that
   asks about every load is a checklist people tick without reading. */
export function needsOwnerConfidence({ capacityEvidence, orderIds, decisions }) {
  const ids = Array.from(new Set((orderIds || []).map(String)));
  if (ids.length < 2) return false;
  if (String(capacityEvidence || '').toUpperCase() === 'OBSERVED') return false;
  return !decisionFor(decisions, ids);
}

/* The words for how well HSF knows the truck. Never "0.6 left" for a number
   nobody measured. */
export function confidenceWords(capacityEvidence) {
  const e = String(capacityEvidence || '').toUpperCase();
  if (e === 'OBSERVED') return 'Measured on a real load.';
  if (e === 'UNKNOWN' || !e) return 'Nobody has measured this truck.';
  return 'Model estimate. This truck size has not been proven by a real load.';
}

/* ---------------------------------------------------------------------------
   THE PLAN, ANNOTATED
   --------------------------------------------------------------------------- */

/* Every load on a plan, told in physical terms, with the engine's estimate
   beside it and the owner's decision on top. Mutates the segments (they are
   this response's own objects) and returns the summary a screen reads.
   Deliberately says nothing about whether a load "is fine": HSF's opinion is
   the model, and the model is what is in question. */
export function annotateLoadFit(plan, { decisions = [], separations = [] } = {}) {
  const reviews = [], violations = [];
  for (const a of ((plan && plan.assignments) || [])) {
    const evidence = a.capacity_evidence || null;
    /* ONE QUESTION, AT THE MARGIN (5.0H.80, Phase 10).
     *
     * Every multi-delivery load on a MODEL_ESTIMATE truck is, strictly, a load
     * nobody has proven. Asking about all of them would be a checklist, and
     * checklists get ticked. The judgement is only needed where the model is
     * closest to being wrong: the heaviest load of the driver's day that he has
     * not already ruled on. If that one goes on, a lighter one is not a new
     * question; if it does not, the replan produces a new heaviest load and
     * HSF asks again about that. */
    const askable = (a.load_segments || []).filter((seg) => needsOwnerConfidence({
      capacityEvidence: evidence,
      orderIds: (seg.orders || []).map((o) => o.order_id),
      decisions
    }));
    const heaviest = askable.reduce((worst, seg) =>
      (!worst || Number(seg.capacity_used || 0) > Number(worst.capacity_used || 0)) ? seg : worst,
      null);
    for (const seg of (a.load_segments || [])) {
      const orderIds = (seg.orders || []).map((o) => o.order_id);
      const decision = decisionFor(decisions, orderIds);
      const broken = brokenPairs(orderIds, separations);

      seg.capacity_evidence = evidence;
      seg.capacity_confidence = confidenceWords(evidence);
      seg.owner_decision = decision
        ? { verdict: decision.verdict, source: decision.source, at: decision.created_at }
        : null;
      seg.needs_owner_confidence = heaviest === seg;
      seg.separation_violation = broken.length > 0;

      if (seg.needs_owner_confidence) {
        reviews.push({
          driver_id: a.driver_id, driver_name: a.driver_name || null,
          segment: seg.segment, label: seg.label,
          order_ids: orderIds,
          deliveries: orderIds.length,
          pieces_total: seg.pieces_total === undefined ? null : seg.pieces_total,
          je_used: seg.capacity_used, capacity_je: seg.capacity_juniors,
          capacity_evidence: evidence
        });
      }
      /* A load that still breaks a decision the owner already made is said out
         loud rather than shipped quietly — the planner could not honour it. */
      if (broken.length) {
        violations.push({ driver_id: a.driver_id, segment: seg.segment, pairs: broken });
      }
    }
  }
  return {
    reviews,
    violations,
    decisions: (decisions || []).map((d) => ({
      verdict: d.verdict, source: d.source, order_ids: d.order_ids,
      je_total: d.je_total, capacity_je: d.capacity_je,
      capacity_evidence: d.capacity_evidence, at: d.created_at
    })),
    separations: (separations || []).map((s) => ({ a: s.orderIdA, b: s.orderIdB }))
  };
}

function brokenPairs(orderIds, separations) {
  const ids = new Set((orderIds || []).map(String));
  return (separations || [])
    .filter((s) => ids.has(String(s.orderIdA)) && ids.has(String(s.orderIdB)))
    .map((s) => [s.orderIdA, s.orderIdB]);
}
