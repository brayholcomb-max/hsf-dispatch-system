/* AN ADDRESS THAT COSTS MORE TO REACH THAN IT PAYS (5.0H.58, Phase 6).

   THE PROBLEM THIS IS FOR. HSF prices firewood, not driving. A Freshman
   delivered eight minutes from the barn and the same Freshman fifty-five
   minutes away are the same price and nothing like the same job: the second
   one is nearly two hours of a driver's Saturday, there and back, before any
   wood is moved. Nobody notices until the day is planned and the route is
   impossible, and by then the customer has been told a price.

   SO A LONG ADDRESS BECOMES A DECISION, TAKEN BEFORE ANYTHING IS PROMISED.

   WHAT IS COMPUTED, AND WHAT IS NOT:

     COMPUTED   one-way ROAD minutes and ROAD miles from the barn, from real
                road data — never a straight line. A crow flies over Lake
                Lambeth; a truck drives round it, and the difference is forty
                minutes.

     PROPOSED   a surcharge, from the arithmetic below, shown with every number
                that produced it.

     NEVER      a price. The proposal is a starting point for a conversation
                Harlan has with a customer. Nothing here changes what anybody
                owes until he records that the customer accepted it, edits the
                figure, or waives it with a reason.

   THE ARITHMETIC, stated so it can be argued with rather than reverse-
   engineered from the code:

     excess minutes    = one-way minutes − 45          the part beyond normal
     excess miles      = miles × (excess minutes / one-way minutes)
     labour            = 2 × (excess minutes / 60) × $16    there and back
     mileage           = 2 × excess miles × $0.76           there and back
     cost              = labour + mileage
     surcharge         = ceil to the next $5 of (cost × 1.35), minimum $25

   THE 1.35 IS NOT A MARGIN ON WOOD. It covers what the cost line does not:
   the Saturday capacity this trip consumes, the reload it may force, and the
   risk of a long drive going wrong far from the barn.

   OVER NINETY MINUTES ONE WAY, no number is offered. Three hours of round trip
   is a different business decision from a surcharge, and it defaults to a
   manual quote or a polite decline.

   AND THE PRODUCT SUBTOTAL MATTERS TOO. A single Freshman an hour away is not
   worth the Saturday it costs even with the surcharge on it, so a minimum
   sensible order is recommended alongside the fee. */

import { salutationOrNull, customerGreeting, withoutEmDash } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const BARN_ADDRESS = '4081 Timber Ridge Road, Ball Ground, GA';

/* Beyond this, the drive is no longer ordinary. */
export const FREE_MINUTES = 45;

/* Beyond this, no automatic number is offered at all. */
export const MANUAL_QUOTE_MINUTES = 90;

export const DRIVER_HOURLY_CENTS = 1600;      // $16.00
export const MILEAGE_CENTS_PER_MILE = 76;     // $0.76
export const OVERHEAD_MULTIPLIER = 1.35;
export const MINIMUM_SURCHARGE_CENTS = 2500;  // $25.00
export const ROUNDING_CENTS = 500;            // up to the next $5

/* The product subtotal below which a long trip is not worth the Saturday, even
   with the surcharge on it. */
export const RECOMMENDED_SUBTOTAL_CENTS = 10900;  // $109.00

export const DISTANCE_STATES = [
  'LOCAL',                        // inside the normal area; nothing to decide
  'AWAITING_DISTANCE_FEE_APPROVAL', // a fee is proposed and nobody has answered
  'FEE_ACCEPTED',                 // the customer said yes
  'FEE_WAIVED',                   // Harlan decided not to charge it, with a reason
  'MANUAL_QUOTE_REQUIRED',        // too far for a formula
  'NEEDS_REVIEW',                 // the map is on and this address could not be routed
  'UNCHECKED'                     // the map is off; nobody has been able to look
];

/* TWO WAYS OF NOT KNOWING, AND THEY ARE NOT THE SAME.
 *
 * The first version of this treated every failure to measure as NEEDS_REVIEW,
 * which blocks the day. Running the suites caught what that means in practice:
 * with the map switched off — a state HSF is built to survive, and the second
 * rule of this business is that it must be runnable whether the app works or
 * not — editing ANY address made that order unplannable. The software would
 * have stopped a Saturday over a Google key.
 *
 *   NEEDS_REVIEW   the map is working and it could not route THIS ADDRESS.
 *                  That is a fact about the address, and it blocks: an address
 *                  no map can find is one a driver may not find either.
 *
 *   UNCHECKED      the map is off, or the provider was unreachable. That is a
 *                  fact about HSF's tooling, not about the customer. It does
 *                  not block anything. It is said out loud on the day so
 *                  nobody believes distances were checked when they were not.
 *
 * The failure this whole feature exists to prevent — a long address treated as
 * a short one by default — is still prevented in both: neither reads as LOCAL,
 * and neither carries a fee. */
const MAP_IS_OFF = ['NOT_CONFIGURED', 'ERROR', 'NO_HOME_BASE', 'TOO_LARGE'];
export const roadFailureState = (reason) =>
  MAP_IS_OFF.indexOf(String(reason || '').toUpperCase()) === -1 ? 'NEEDS_REVIEW' : 'UNCHECKED';

const money = (cents) => '$' + (Math.round(cents) / 100).toFixed(2);
const roundUp = (cents, to) => Math.ceil(cents / to) * to;

/* ---------------------------------------------------------------------------
   THE PROPOSAL
   --------------------------------------------------------------------------- */

/* `minutes` and `miles` are ONE WAY, from real road data. `subtotalCents` is
   the wood, before any fee. Everything returned is either a measured number or
   arithmetic on measured numbers — there is no estimate hiding in here. */
export function distanceQuote({ minutes, miles, subtotalCents = null } = {}) {
  const oneWayMinutes = Number(minutes);
  const oneWayMiles = Number(miles);

  if (!isFinite(oneWayMinutes) || oneWayMinutes <= 0) {
    return {
      state: 'NEEDS_REVIEW', required: true,
      why: 'The drive to this address could not be measured, so it cannot be ' +
        'treated as local. Check the address.',
      minutes: null, miles: null, surcharge_cents: null
    };
  }

  const measuredMiles = isFinite(oneWayMiles) && oneWayMiles > 0 ? oneWayMiles : null;

  if (oneWayMinutes <= FREE_MINUTES) {
    return {
      state: 'LOCAL', required: false,
      why: money(0) + ' — ' + Math.round(oneWayMinutes) + ' minutes from the barn is ' +
        'inside the normal delivery area.',
      minutes: Math.round(oneWayMinutes), miles: measuredMiles === null ? null : round1(measuredMiles),
      surcharge_cents: 0
    };
  }

  const excessMinutes = oneWayMinutes - FREE_MINUTES;
  const excessMiles = measuredMiles === null
    ? null : measuredMiles * (excessMinutes / oneWayMinutes);

  const labourCents = 2 * (excessMinutes / 60) * DRIVER_HOURLY_CENTS;
  const mileageCents = excessMiles === null ? 0 : 2 * excessMiles * MILEAGE_CENTS_PER_MILE;
  const costCents = labourCents + mileageCents;
  const withOverhead = costCents * OVERHEAD_MULTIPLIER;
  const surcharge = Math.max(MINIMUM_SURCHARGE_CENTS, roundUp(withOverhead, ROUNDING_CENTS));

  const tooFar = oneWayMinutes > MANUAL_QUOTE_MINUTES;

  const subtotal = subtotalCents === null || subtotalCents === undefined
    ? null : Number(subtotalCents);
  const subtotalTooSmall = subtotal !== null && subtotal < RECOMMENDED_SUBTOTAL_CENTS;

  return {
    state: tooFar ? 'MANUAL_QUOTE_REQUIRED' : 'AWAITING_DISTANCE_FEE_APPROVAL',
    required: true,
    minutes: Math.round(oneWayMinutes),
    miles: measuredMiles === null ? null : round1(measuredMiles),
    excess_minutes: Math.round(excessMinutes),
    excess_miles: excessMiles === null ? null : round1(excessMiles),
    labour_cents: Math.round(labourCents),
    mileage_cents: Math.round(mileageCents),
    cost_cents: Math.round(costCents),
    overhead_multiplier: OVERHEAD_MULTIPLIER,
    surcharge_cents: tooFar ? null : surcharge,
    surcharge_display: tooFar ? null : money(surcharge),
    subtotal_cents: subtotal,
    total_cents: (tooFar || subtotal === null) ? null : subtotal + surcharge,
    total_display: (tooFar || subtotal === null) ? null : money(subtotal + surcharge),

    /* The recommendation, kept separate from the fee: one is what to charge for
       the drive, the other is whether the order is worth making at all. */
    recommended_subtotal_cents: RECOMMENDED_SUBTOTAL_CENTS,
    subtotal_below_recommended: subtotalTooSmall,
    subtotal_note: subtotalTooSmall
      ? 'This is ' + money(subtotal) + ' of wood ' + Math.round(oneWayMinutes) +
        ' minutes away. HSF should not send a truck that far for less than ' +
        money(RECOMMENDED_SUBTOTAL_CENTS) + ' unless it goes out with somebody ' +
        'else on the same run, or you decide otherwise.'
      : null,

    why: tooFar
      ? Math.round(oneWayMinutes) + ' minutes each way is ' +
        (Math.round(oneWayMinutes * 2 / 60 * 10) / 10) + ' hours of driving before any ' +
        'wood is moved. That is a decision, not a surcharge — quote it yourself or ' +
        'tell them HSF does not deliver that far.'
      : Math.round(oneWayMinutes) + ' minutes each way' +
        (measuredMiles === null ? '' : ', ' + round1(measuredMiles) + ' miles') +
        '. The first ' + FREE_MINUTES + ' minutes are normal; the extra ' +
        Math.round(excessMinutes) + ' cost ' + money(costCents) + ' there and back in ' +
        'wages and mileage. A long-distance fee of ' + feeAmountWords(surcharge) +
        ' covers that with the Saturday it uses up.',

    /* Every number that produced the answer, so a person can check it rather
       than believe it. */
    working: tooFar ? null : [
      Math.round(oneWayMinutes) + ' min one way, ' + FREE_MINUTES + ' free → ' +
        Math.round(excessMinutes) + ' min extra',
      (excessMiles === null ? 'miles unknown'
        : round1(excessMiles) + ' extra miles of ' + round1(measuredMiles) + ' total'),
      'wages: 2 × ' + Math.round(excessMinutes) + ' min × ' +
        money(DRIVER_HOURLY_CENTS) + '/hr = ' + money(labourCents),
      'mileage: 2 × ' + (excessMiles === null ? '0' : round1(excessMiles)) + ' mi × ' +
        money(MILEAGE_CENTS_PER_MILE) + ' = ' + money(mileageCents),
      money(costCents) + ' × ' + OVERHEAD_MULTIPLIER + ' = ' + money(withOverhead),
      'rounded up to the next $5, minimum ' + money(MINIMUM_SURCHARGE_CENTS) +
        ' → ' + money(surcharge)
    ]
  };
}

const round1 = (n) => Math.round(Number(n) * 10) / 10;

/* ---------------------------------------------------------------------------
   THE FEE, SAID AS A FEE (PL-3, display only)
   ---------------------------------------------------------------------------
   Before the order has a price, the only number on a long-distance card was
   the fee, printed as "$80.00" (and as "making the total $80.00" when the wood
   had no price at all). That reads as the whole order. Every screen that shows
   the pre-price amount now labels it LONG-DISTANCE FEE, and a total is shown
   only when the wood's price is known. Nothing here computes a fee: the amount
   is whatever the quote or the recorded answer already holds. */

/* The fee amount, in the same dollars-and-cents every other HSF money figure uses. */
export function feeAmountWords(cents) {
  const c = Math.round(Number(cents));
  if (cents === null || cents === undefined || !Number.isFinite(c)) return null;
  return money(c);
}

/* Whether the wood has a price yet, by the same rule the Saturday preflight uses
   (order-readiness.mjs): a deliberate override is a price, $0 due otherwise is not. */
export function orderPriceKnown({ subtotalCents = null, overrideCents = null } = {}) {
  if (overrideCents !== null && overrideCents !== undefined) return true;
  return subtotalCents !== null && subtotalCents !== undefined && Number(subtotalCents) > 0;
}

/* The two lines every long-distance surface draws. `fee_line` is null for a local
   order, which has no fee line at all. `total_line` is null when there is no
   fee to add; otherwise it is the known total, or says plainly there is none. */
/* The two lines as one sentence run, for a card or a toast. Null when there is no fee line. */
export function feeSentence(shown) {
  const parts = [shown && shown.fee_line, shown && shown.total_line].filter(Boolean);
  return parts.length ? parts.join('. ') + '.' : null;
}

export function feePresentation({ state, feeCents = null, subtotalCents = null, priceKnown = false } = {}) {
  const s = String(state || 'LOCAL').toUpperCase();
  if (s === 'LOCAL' || s === 'UNCHECKED' || s === 'NOT_MEASURED') return { fee_line: null, total_line: null };
  if (s === 'FEE_WAIVED') return { fee_line: 'LONG-DISTANCE FEE: waived', total_line: null };
  const hasFee = feeCents !== null && feeCents !== undefined && Number.isFinite(Number(feeCents));
  if (!hasFee || s === 'MANUAL_QUOTE_REQUIRED' || s === 'NEEDS_REVIEW') {
    return { fee_line: 'LONG-DISTANCE FEE: not decided', total_line: null };
  }
  const fee = feeAmountWords(feeCents);
  const fee_line = s === 'FEE_ACCEPTED'
    ? 'LONG-DISTANCE FEE: ' + fee + ' (agreed)'
    : 'LONG-DISTANCE FEE: ' + fee + ' (suggested, not agreed yet)';
  const total_line = priceKnown && subtotalCents !== null && subtotalCents !== undefined
    ? 'Order total with the fee: ' + money(Number(subtotalCents) + Number(feeCents))
    : 'The order price is not set yet, so there is no order total';
  return { fee_line, total_line };
}

/* THE MESSAGE, WORD FOR WORD AS THE OWNER WROTE IT. Nothing is added to it and
   nothing is softened: a sentence a person is going to send to a customer is
   the owner's to write, not the software's. */
export function customerMessage({ surchargeCents, totalCents }) {
  if (surchargeCents === null || surchargeCents === undefined ||
      totalCents === null || totalCents === undefined) return null;
  return 'Thanks for your order. Your address is outside our standard delivery area, ' +
    'so delivery has a ' + money(surchargeCents) + ' long-distance fee, making your total ' +
    money(totalCents) + '. Would you like us to continue?';
}

/* THE SAME WORDS, ADDRESSED AND SIGNED (OS1, owner rule 2026-09-25). Every customer contact says
   "Mr. <last name>" and who is writing. The owner's sentence is unchanged; it is greeted and
   introduced the way every other HSF text is. No last name, no draft: the sheet says CUSTOMER
   LAST NAME NEEDED instead (never an invented surname, never a first name). */
export function customerFeeText({ surchargeCents, totalCents, customerName, title = null, actor = null }) {
  const body = customerMessage({ surchargeCents, totalCents });
  if (!body) return null;
  const who = salutationOrNull(customerName, { title });
  if (!who) return null;
  return withoutEmDash(customerGreeting(customerName, { title }) + ', ' + senderPhrase(actor) + ' ' + body);
}

/* ---------------------------------------------------------------------------
   IS THIS ORDER ALLOWED TO BE PROMISED OR PLANNED?
   --------------------------------------------------------------------------- */

/* An order waiting on a distance decision must not be acknowledged with a
   price, texted a day-before update, or finally planned into a Saturday. It is
   not refused and it is not cancelled — it is waiting on one answer from one
   person. */
export function isSettled(state) {
  const s = String(state || 'LOCAL').toUpperCase();
  /* UNCHECKED is settled for the purpose of getting a Saturday out of the
     barn, and unsettled for the purpose of telling the truth about it — see
     the note on the two ways of not knowing, above. */
  return s === 'LOCAL' || s === 'FEE_ACCEPTED' || s === 'FEE_WAIVED' || s === 'UNCHECKED';
}

export function blocksPromise(state) {
  return !isSettled(state);
}

/* ---------------------------------------------------------------------------
   THE ROAD
   --------------------------------------------------------------------------- */

/* ONE-WAY ROAD MINUTES AND MILES FROM THE BARN. Real road data or nothing:
   when the map is off, the key is missing, or the address cannot be routed,
   this returns `available: false` and the caller must treat the order as
   NEEDS_REVIEW. It must never assume the order is local — the whole failure
   this feature exists to prevent is a long address being treated as a short
   one by default. */
export async function roadFromBarn(env, db, address, {
  computeTravelMatrix, homeBasePoint, fetchImpl, force = false, syntheticRoad = false
} = {}) {
  const clean = String(address || '').trim();
  if (!clean) return { available: false, reason: 'NO_ADDRESS' };

  const home = await homeBasePoint(db);
  if (!home) return { available: false, reason: 'NO_HOME_BASE' };

  const res = await computeTravelMatrix(env, db, [home, { address: clean }], {
    mode: 'ROAD_NETWORK', fetchImpl, force, syntheticRoad
  });
  if (!res || !res.ok) {
    return { available: false, reason: (res && res.status) || 'ERROR' };
  }
  let minutes = null, miles = null;
  try {
    minutes = res.matrix.minutes(0, 1, 0);
    miles = res.matrix.miles(0, 1, 0);
  } catch {
    return { available: false, reason: 'UNREADABLE' };
  }
  if (!isFinite(minutes) || minutes <= 0) return { available: false, reason: 'UNROUTABLE' };
  return { available: true, minutes, miles: isFinite(miles) ? miles : null,
           basis: res.basis || 'REAL_ROAD_DATA' };
}
