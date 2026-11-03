/* THE PHYSICAL JUNIOR, AND WHAT IT MEANS FOR A TRUCK.

   A Junior is a fixed PHYSICAL QUANTITY of firewood. Today HSF happens to cut
   that quantity into about 210 pieces, but the piece count is a property of how
   the wood was split, not of how much wood it is. If the saw changes and a
   Junior becomes 190 bigger pieces, it is the same pile — and a truck that held
   1.45 Juniors still holds 1.45 Juniors.

   That is the whole reason this file exists separately from the package
   standards. `standards.packages.JUNIOR.count` is a pricing and counting fact.
   `junior_stacked_cuft` is a physical fact. Wiring them together was the bug
   waiting to happen, so they are not wired together.

   HOW THE CONSTANT WAS ESTABLISHED

   One real load, described by the owner:

     - his 2014 Ford F-150 Lariat SuperCrew, 5.5-ft Styleside box
     - Ford's published cargo box volume for that box: 55.4 cubic feet
     - one Junior, THROWN in loose, tailgate closed, level with the bed rails
     - the owner put it at about 90% of the usable level bed

   So one Junior LOOSE occupies about 0.90 x 55.4 = 49.86 cubic feet.

   Drivers do not throw wood in. They stack it, which is tighter. The published
   forestry relationship between the same wood measured three ways is:

     1 solid cubic metre  ~  1.4286 stacked cubic metres  (a stere)
     1 solid cubic metre  ~  2.0    loose/bulk cubic metres

   Dividing one by the other gives stacked ~ 0.7143 x loose for the same wood,
   which is the conversion used here. It is a GENERIC FORESTRY ASSUMPTION about
   split firewood, not a measurement of HSF's wood, and it is stored as such.
   The first real Saturday of loading will be better evidence than it is.

   Everything downstream is division:

     model_capacity_je = usable level cargo-box volume / junior_stacked_cuft

   WHAT THIS IS NOT

   It is a VOLUME AND FIT model. It says nothing about weight, payload, GVWR or
   whether a load is safe to drive, and it must never be presented as if it did. */

export const CAPACITY_MODEL_REV = 3;

/* ---------------------------------------------------------------------------
   REVISION 2 — WHAT HSF ACTUALLY FILLS, NOT WHAT THE BROCHURE MEASURES.

   Revision 1 divided the manufacturer's published cargo-box volume by the
   physical Junior. That volume is measured to the top of the metal bed rails,
   and it produced a Tacoma that held 0.75 Juniors — less than one Junior, which
   would have meant the planner never gave a Tacoma a Junior, the truck never
   carried one, and no evidence was ever gathered to contradict the model. A
   wrong number that prevents its own correction is the worst kind.

   The owner then described how HSF actually loads: stacked, tailgate closed,
   filled as full as is practical, and a normal full load reaches ABOUT CAB
   HEIGHT, sometimes rising a little higher in the middle. So the rail line is
   not the top of the load. It is roughly halfway up it.

   This matches the US Forest Service's own firewood guidance, which sizes a
   pickup load as length x width x the ACTUAL OR ANTICIPATED LOAD HEIGHT rather
   than the height of the bed walls.

   TWO VOLUMES ARE NOW KEPT, AND THEY ANSWER DIFFERENT QUESTIONS:

     RAIL-LEVEL      the manufacturer's box volume. Identity, geometry, audit,
                     and a hard lower bound. Never thrown away.
     HSF OPERATIONAL the volume HSF actually fills: the same bed footprint taken
                     up to about cab-roof height. This is what the planner uses.

   HOW THE STACK HEIGHT IS DERIVED, AND WHY IT IS NOT A GUESS.

   Bed-floor-height-from-the-ground is not published by any of these makers, so
   deriving the cab-roof height by subtraction would mean inventing the very
   number the answer is most sensitive to. Instead the stack height is built
   from two published figures and ONE modelled quantity:

     stack height = published box depth + cab rise above the bed rails

   The cab rise is the same physical thing on every pickup — the greenhouse
   standing proud of the bed-rail line — which is why one figure serves the
   fleet and why one real load will calibrate all of them at once.

   16 inches is used, and it cross-checks against published overall heights: it
   implies a bed floor 35.5 in off the ground on a 4x4 Tacoma (70.6 in overall),
   33.8 in on a Colorado (70.7 in), 38.2 in on a 4x4 F-150 SuperCrew (75.6 in)
   and 40.5 in on a lifted ZR2 (78.9 in). Every one of those is a plausible
   loading height for that truck, and the figure is at the conservative end of
   the 16-19 in range those heights imply.

   THE CROWN IS DELIBERATELY NOT MODELLED. The owner says a very full load rises
   slightly above cab height in the middle. That is real, and it is left as
   unmodelled upside rather than turned into a multiplier nobody can defend. The
   first real Saturday will measure it, and an observed load beats arithmetic.
   --------------------------------------------------------------------------- */
/* ---------------------------------------------------------------------------
   REVISION 3 (5.0H.55): THE CAB-HEIGHT ASSUMPTION IS RETIRED.

   Everything above this line describes revision 2, which assumed an HSF load
   rises to about cab-roof height — 16 inches above the bed rails. That was the
   owner's description when it was written. It is no longer his operating fact,
   and it is kept above only so the history of the number is readable.

   WHAT THE OWNER ACTUALLY DESCRIBES NOW:

     Drivers load STACKED, using nearly the whole bed footprint, rounded over
     the top. The CROWN — the tallest point, in the middle — may approach
     roughly ten inches above the rails. That is rough. Some of it is given back
     to the gaps needed to hook straps, and the wheelbarrow rides on top of the
     wood. Nothing may be loaded so it can fall out or reach the back window.

   WHY THIS IS NOT SIMPLY "CHANGE 16 TO 10".

   Replacing one guess with a smaller guess is still a guess, and it would be
   wrong in a specific, knowable way: **a crown is the tallest point of a
   rounded load; capacity needs the effective AVERAGE extra height across the
   whole bed.** A load that peaks ten inches over the rails in the middle and
   tapers to nothing at the sides does not carry ten inches everywhere. So the
   model now keeps the two apart:

     MAX_CROWN_ABOVE_RAILS_IN        what the owner can see at the peak. Not
                                     used for capacity. Recorded so the
                                     distinction survives the next person.
     EFFECTIVE_STACK_RISE_IN         the average extra height over the bed, and
                                     the only one capacity uses.

   THE EFFECTIVE AVERAGE IS AN OWNER ESTIMATE AND SAYS SO. A rounded crown
   approaching ten inches at the centre and tapering to the rails averages
   somewhere around four to six inches over the footprint. Five is taken as a
   conservative middle. It is labelled OWNER_ESTIMATE, never MEASURED, and
   `scripts/capacity-sensitivity.mjs` prints what three, five, seven and a
   deliberately unrealistic flat ten would each do to every truck HSF owns.

   WHAT THIS COSTS, STATED PLAINLY: it takes roughly a third off every modelled
   truck. That is the point — the old number was flattering, and a plan built on
   a truck that holds less than the plan believes ends in a reload nobody
   budgeted for, or wood left at the barn.

   AND IT IS STILL THE WEAKEST KIND OF EVIDENCE. One real load that left the
   barn outranks every line of this arithmetic, which is why
   `capacity-learning.mjs` exists and why an observed fit is never overwritten
   by a model.
   --------------------------------------------------------------------------- */

/* The peak of the rounded load. NOT a capacity input — see above. */
export const MAX_CROWN_ABOVE_RAILS_IN = 10.0;

/* The average extra height over the whole bed, which is what capacity uses. */
export const EFFECTIVE_STACK_RISE_IN = 5.0;

/* Kept under its old name so revision-2 history and the sensitivity script can
   still ask what the retired assumption said. Nothing in planning reads it. */
export const RETIRED_CAB_RISE_ABOVE_RAILS_IN = 16.0;

/* The default every capacity computation now uses. */
export const CAB_RISE_ABOVE_RAILS_IN = EFFECTIVE_STACK_RISE_IN;

/* Solid : stacked : loose, for split firewood. The stere is the standard
   stacked unit; the loose figure is the usual bulk-delivery equivalence. */
export const SOLID_TO_STACKED = 1.4286;
export const SOLID_TO_LOOSE = 2.0;
export const LOOSE_TO_STACKED = +(SOLID_TO_STACKED / SOLID_TO_LOOSE).toFixed(4); // 0.7143

export const MODEL_V1 = {
  rev: 1,
  reference_truck: '2014 Ford F-150 Lariat SuperCrew, 5.5-ft Styleside box',
  reference_box_cuft: 55.4,
  reference_box_source: 'Ford published cargo box volume, 5.5-ft Styleside',
  reference_fill_fraction: 0.90,
  reference_stacking: 'THROWN',
  loose_to_stacked_factor: LOOSE_TO_STACKED,
  factor_source:
    'Generic split-firewood volume relationship: 1 solid m3 ~ 1.4286 stacked m3 ' +
    '(stere) and ~ 2.0 loose m3, so stacked ~ 0.7143 x loose. Forestry ' +
    'convention, not an HSF measurement.',
  planning_quantum_je: 0.05,
  basis:
    'One owner-described reference load, converted from thrown to stacked with a ' +
    'published forestry factor. This is a MODEL. It is not a measurement of any ' +
    'HSF truck, and it says nothing about weight or payload.'
};

export function juniorLooseCuft(m = MODEL_V1) {
  return round3(m.reference_box_cuft * m.reference_fill_fraction);
}

export function juniorStackedCuft(m = MODEL_V1) {
  return round3(juniorLooseCuft(m) * m.loose_to_stacked_factor);
}

function round3(n) { return Math.round(n * 1000) / 1000; }

/* Down to the grid, never up.

   Rounding a capacity up is how a driver ends up at the last house of the day
   with an empty truck; rounding it down costs a fraction of a load. The two
   errors are not the same size, so the rounding is not symmetric. */
export function toPlanningJe(rawJe, quantum = MODEL_V1.planning_quantum_je) {
  if (!Number.isFinite(rawJe) || rawJe <= 0) return null;
  const p = Math.floor((rawJe + 1e-9) / quantum) * quantum;
  return p > 0 ? Math.round(p * 1000) / 1000 : null;
}

/* USABLE LEVEL CARGO-BOX VOLUME -> JUNIOR-EQUIVALENTS.

   `boxCuft` must be a level box volume: what fits between the floor and the
   rails with the tailgate shut. Wood heaped above the rails is real and common,
   and it is exactly the thing a real load should later prove — it is not
   something this model is allowed to assume. */
export function modelCapacityJe(boxCuft, m = MODEL_V1) {
  const box = Number(boxCuft);
  if (!Number.isFinite(box) || box <= 0) return null;
  const junior = juniorStackedCuft(m);
  if (!(junior > 0)) return null;
  const raw = box / junior;
  return {
    box_cuft: round3(box),
    junior_stacked_cuft: junior,
    raw_je: round3(raw),
    planning_je: toPlanningJe(raw, m.planning_quantum_je),
    model_rev: m.rev
  };
}

/* A box volume from dimensions, for trucks whose maker never published one.

   DELIBERATELY CONSERVATIVE. The width used is the distance BETWEEN THE WHEEL
   HOUSINGS, not the width at the rails, because that is the width available for
   the full height of a stack. A real bed is wider above the wheel wells, so
   this understates — which is the direction an error should point. */
export function boxCuftFromDims({ floor_length_in, between_wheelhouses_in, height_in }) {
  const L = Number(floor_length_in), W = Number(between_wheelhouses_in), H = Number(height_in);
  if (![L, W, H].every((n) => Number.isFinite(n) && n > 0)) return null;
  return round3((L * W * H) / 1728);
}


/* ---------------------------------------------------------------------------
   THE OPERATIONAL ENVELOPE
   --------------------------------------------------------------------------- */

/* EFFECTIVE HORIZONTAL AREA, taken from the published volume rather than from
   length x width.

   Dividing the manufacturer's box volume by its own depth keeps every loss the
   manufacturer already measured — the wheel housings, the tapered sides, the
   bulkhead — instead of pretending a bed is a rectangular box. It is also
   CONSERVATIVE for our purpose: those losses are concentrated low down around
   the wheel wells, so the real area available higher up is larger than this
   average. Being wrong in that direction costs a fraction of a load; being
   wrong the other way sends a driver out short. */
export function effectiveBedAreaSqft(boxCuft, boxDepthIn) {
  const v = Number(boxCuft), d = Number(boxDepthIn);
  if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(d) || d <= 0) return null;
  return round3(v / (d / 12));
}

export function stackHeightIn(boxDepthIn, cabRise = CAB_RISE_ABOVE_RAILS_IN) {
  const d = Number(boxDepthIn);
  if (!Number.isFinite(d) || d <= 0) return null;
  return round3(d + cabRise);
}

/* The whole model for one truck, both volumes, with everything it took to get
   there so a number on a screen can always be argued with. */
export function hsfOperationalCapacity({ boxCuft, boxDepthIn, boxSource,
                                         cabRise = CAB_RISE_ABOVE_RAILS_IN,
                                         model = MODEL_V1 }) {
  const area = effectiveBedAreaSqft(boxCuft, boxDepthIn);
  const stack = stackHeightIn(boxDepthIn, cabRise);
  if (area === null || stack === null) return null;

  const junior = juniorStackedCuft(model);
  const envelope = round3(area * (stack / 12));
  const railJe = round3(Number(boxCuft) / junior);
  const rawJe = round3(envelope / junior);

  return {
    rail_level_box_cuft: round3(Number(boxCuft)),
    rail_level_je: railJe,
    rail_level_planning_je: toPlanningJe(railJe, model.planning_quantum_je),
    box_depth_in: round3(Number(boxDepthIn)),
    effective_area_sqft: area,
    cab_rise_above_rails_in: cabRise,
    stack_height_in: stack,
    hsf_envelope_cuft: envelope,
    hsf_raw_je: rawJe,
    hsf_planning_je: toPlanningJe(rawJe, model.planning_quantum_je),
    junior_stacked_cuft: junior,
    model_rev: CAPACITY_MODEL_REV,
    box_source: boxSource || null,
    method:
      'Effective bed area = published box volume / published box depth, which keeps ' +
      'the wheel-well and taper losses the manufacturer already measured. Stack ' +
      'height = box depth + ' + cabRise + ' in of effective average rise above the ' +
      'rails. HSF loads stacked across nearly the whole bed and rounded over the ' +
      'top; the crown may approach ' + MAX_CROWN_ABOVE_RAILS_IN + ' in at the ' +
      'centre, but a crown is a peak and capacity needs the average, so the ' +
      'average is what is used. That average is an OWNER ESTIMATE, not a ' +
      'measurement. Volume and fit only: this says nothing about weight, payload ' +
      'or what is safe to drive.'
  };
}

/* A rail-level box volume for a bed the maker never published one for.
   Two tiers, because a pickup bed is not one width: narrow between the wheel
   housings, full width above them. */
export function railBoxCuftTwoTier({ floor_length_in, between_wheelhouses_in,
                                     full_width_in, wheelhouse_height_in, depth_in }) {
  const L = Number(floor_length_in), Wn = Number(between_wheelhouses_in);
  const Wf = Number(full_width_in), Hw = Number(wheelhouse_height_in), D = Number(depth_in);
  if (![L, Wn, Wf, Hw, D].every((n) => Number.isFinite(n) && n > 0)) return null;
  if (Hw >= D) return round3((L * Wn * D) / 1728);
  return round3((L * (Wn * Hw + Wf * (D - Hw))) / 1728);
}

/* ---------------------------------------------------------------------------
   PACKAGES: WHICH ONES ARE A VOLUME, AND WHICH ONES ARE A COUNT.

   HSF's own SOP already draws this line and the code had blurred it. A
   Sophomore's photo shows a DELIVERED VOLUME; a Freshman is a stated number of
   pieces. So a Sophomore's size must not move when the saw changes, and a
   Freshman's must.

   The Sophomore ratio is one third, which is what 70 pieces against 210 has
   always meant physically. It is pinned here as a physical constant so that
   re-cutting a Junior into 190 pieces changes what a Junior COSTS and how many
   pieces it CONTAINS without changing how much room it takes in a truck.
   --------------------------------------------------------------------------- */
/* WHICH PACKAGES ARE A PHYSICAL AMOUNT, AND WHICH ARE A COUNT (5.0H.55, Part 22).
 *
 * The owner's rule, stated plainly: **the package is the pile in the website
 * photograph.** When the average piece gets smaller, the piece TARGET goes up so
 * the customer still receives the same physical amount. Piece count is a way of
 * hitting the photo, not the definition of the product.
 *
 * That makes the failure mode precise. Raise the Junior target from 190 to 210
 * because the wood was split smaller, and any package whose size is DERIVED
 * from that count silently shrinks — same photo, same pile, same money, less
 * volume in the planner, and every truck appears to hold more of them. Nothing
 * physical changed.
 *
 * FRESHMAN JOINS THE PHYSICAL LIST. It was piece-derived because the code was
 * written before that rule was stated, not because a Freshman is a count. It is
 * a photographed product like the others. Its ratio is pinned at what the
 * current standard already computes, so today's planning is unchanged and
 * tomorrow's piece-count edit cannot move it.
 *
 * CUSTOM STAYS COUNT-DERIVED, and is the only one that should be: a custom
 * order genuinely is an agreed number of pieces, with no photograph behind it.
 *
 * None of these is a measurement. Replacing any of them with a measured stacked
 * volume is a straight improvement, and is the reason the numbers are named
 * here rather than scattered. */
export const PHYSICAL_PACKAGE_JE = {
  JUNIOR: 1,
  SOPHOMORE: 1 / 3,
  /* A little more than three Juniors (senior-3-1, owner 2026-11-02); pricing.js seniorJe() is the authority. */
  SENIOR: 3.1,
  /* 20 of 210 at the standard in force when this was pinned. Kept as the
     arithmetic rather than a rounded decimal so the origin stays readable. */
  FRESHMAN: 20 / 210
};

/* The only package whose size legitimately follows the piece count. */
export const PIECE_DERIVED_PACKAGES = ['CUSTOM'];

/* A MODEL FROM WHAT A PERSON CAN ACTUALLY MEASURE.

   The fleet was loaded from manufacturer publications. A driver adding a truck
   on his phone has a tape measure, not a brochure: length, width and depth of
   his own bed. This turns those three numbers into the same rev-2 answer so
   that a truck added tomorrow needs no script, no migration and no pass — the
   whole point of a truck being one fact away from being plannable.

   ONE ALLOWANCE IS APPLIED, AND IT IS NAMED. Somebody measuring rail to rail
   measures across the wheel housings, which are not usable for the lower part
   of the stack. Published cargo volumes already have that loss baked in; a tape
   measure does not. 0.85 is the allowance, deliberately on the pessimistic side
   — and it is partly offset by the centre crown this model still refuses to
   count, so the two unknowns lean against each other. */
export const WHEELHOUSE_ALLOWANCE = 0.85;

export function modelFromMeasuredBed({ bed_length_in, bed_width_in, side_height_in,
                                       cabRise = CAB_RISE_ABOVE_RAILS_IN, model = MODEL_V1 }) {
  const L = Number(bed_length_in), W = Number(bed_width_in), D = Number(side_height_in);
  if (![L, W, D].every((v) => Number.isFinite(v) && v > 0)) return null;

  const railCuft = round3((L * W * D * WHEELHOUSE_ALLOWANCE) / 1728);
  const out = hsfOperationalCapacity({
    boxCuft: railCuft, boxDepthIn: D, cabRise, model,
    boxSource: 'Measured bed ' + L + ' x ' + W + ' x ' + D + ' in, with a ' +
      WHEELHOUSE_ALLOWANCE + ' allowance for the wheel housings a tape measure ' +
      'cannot subtract'
  });
  return out ? { ...out, measured: true, wheelhouse_allowance: WHEELHOUSE_ALLOWANCE } : null;
}
