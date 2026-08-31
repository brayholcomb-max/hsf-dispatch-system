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

export const CAPACITY_MODEL_REV = 1;

/* Solid : stacked : loose, for split firewood. The stere is the standard
   stacked unit; the loose figure is the usual bulk-delivery equivalence. */
export const SOLID_TO_STACKED = 1.4286;
export const SOLID_TO_LOOSE = 2.0;
export const LOOSE_TO_STACKED = +(SOLID_TO_STACKED / SOLID_TO_LOOSE).toFixed(4); // 0.7143

export const MODEL_V1 = {
  rev: CAPACITY_MODEL_REV,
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
