/* SUPERSEDED IN PART (delivery-fee-economics-1, owner rule 2026-10-08). Delivery is INCLUDED in every
   product through 45 road minutes one way; past that the recommendation is
   max($20, $2 x (minutes - 45)) to the nearest $5, scaled for extra trips, from ONE policy object
   (delivery-fee-policy.mjs). The wages-plus-mileage-times-1.35 arithmetic described below is no
   longer what a customer is recommended; it survives only as the Operator's ESTIMATED incremental
   cost. The states, the quote store and the accept path below are unchanged.

   AN ADDRESS THAT COSTS MORE TO REACH THAN IT PAYS (5.0H.58, Phase 6).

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

import { salutationOrNull, withoutEmDash } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';
import { DEFAULT_POLICY, normalizePolicy, recommendDeliveryFee } from './delivery-fee-policy.mjs';

export const BARN_ADDRESS = '4081 Timber Ridge Road, Ball Ground, GA';

/* Defaults of the policy object; the live values come from operator_settings (delivery-fee-policy.mjs). */
export const FREE_MINUTES = DEFAULT_POLICY.free_minutes;
export const MANUAL_QUOTE_MINUTES = DEFAULT_POLICY.custom_quote_minutes;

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

/* ---------------------------------------------------------------------------
   THE PROPOSAL
   --------------------------------------------------------------------------- */

/* `minutes` and `miles` are ONE WAY, from real road data. `trips` is the expected number of truck
   loads (1 when unknown) and `policy` the delivery fee policy in force when the address was measured.
   `subtotalCents` is the wood, before any fee: it is used for the total and for nothing else. Past
   90 minutes the figure is still produced, with custom_quote_allowed: the Operator may quote by hand
   or decline; nothing is rejected automatically, so the state is the ordinary one. */
export function distanceQuote({ minutes, miles, subtotalCents = null, trips = 1, policy = null } = {}) {
  const oneWayMinutes = Number(minutes);
  const oneWayMiles = Number(miles);
  const pol = normalizePolicy(policy || DEFAULT_POLICY);

  if (!isFinite(oneWayMinutes) || oneWayMinutes <= 0) {
    return {
      state: 'NEEDS_REVIEW', required: true,
      why: 'The drive to this address could not be measured, so it cannot be ' +
        'treated as local. Check the address.',
      minutes: null, miles: null, surcharge_cents: null
    };
  }

  const rec = recommendDeliveryFee({ minutes: oneWayMinutes, miles: oneWayMiles, trips, policy: pol });
  const subtotal = subtotalCents === null || subtotalCents === undefined ? null : Number(subtotalCents);

  if (rec.free) {
    return {
      state: 'LOCAL', required: false,
      why: rec.why, included_label: rec.included_label,
      minutes: rec.minutes, miles: rec.miles, surcharge_cents: 0,
      expected_trips: rec.trips, policy_version: pol.policy_version, custom_quote_allowed: false
    };
  }

  const fee = rec.fee_cents;
  return {
    state: 'AWAITING_DISTANCE_FEE_APPROVAL',
    required: true,
    minutes: rec.minutes,
    miles: rec.miles,
    excess_minutes: rec.minutes - pol.free_minutes,
    excess_miles: null,
    /* The old columns keep the ESTIMATED driver cost; mileage is not a cost (drivers are not reimbursed). */
    labour_cents: rec.estimated_cost_cents,
    mileage_cents: 0,
    cost_cents: rec.estimated_cost_cents,
    overhead_multiplier: null,
    estimated_cost_cents: rec.estimated_cost_cents,
    expected_trips: rec.trips,
    base_cents: rec.base_cents,
    policy_version: pol.policy_version,
    custom_quote_allowed: rec.custom_quote_allowed,
    surcharge_cents: fee,
    surcharge_display: money(fee),
    subtotal_cents: subtotal,
    total_cents: subtotal === null ? null : subtotal + fee,
    total_display: subtotal === null ? null : money(subtotal + fee),
    /* Advice about a minimum sensible order is retired: delivery is included in every product. */
    recommended_subtotal_cents: null,
    subtotal_below_recommended: false,
    subtotal_note: null,
    why: rec.why,
    working: rec.working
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

export function feePresentation({ state, feeCents = null, subtotalCents = null, priceKnown = false, feeIncluded = false } = {}) {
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
  /* A price set by hand as the FINAL TOTAL already has the fee in it: the total is that price, nothing is added. */
  const total_line = priceKnown && subtotalCents !== null && subtotalCents !== undefined
    ? (feeIncluded ? 'Order total, set by hand with the fee included: ' + money(Number(subtotalCents))
      : 'Order total with the fee: ' + money(Number(subtotalCents) + Number(feeCents)))
    : 'The order price is not set yet, so there is no order total';
  return { fee_line, total_line };
}

/* THE FIRST FEE TEXT SAYS THE DRIVE FROM OUR STORAGE, THEN ASKS ONE QUESTION (fee-text-1, OWNER RULE 2026-11-03).

   The owner saw customers measure the drive with our Google Business link, which shows a Cumming address. They
   think they are close, so a fee looks wrong to them. The wood is stored in Ball Ground and the fee is measured from
   there (BARN_ADDRESS above). So the FIRST text that raises a fee, wherever it is built, says:

     Our firewood storage is in Ball Ground, which is about a 46-minute drive from your home. Delivery is free within
     45 minutes, so there is a $20 long-distance fee and your total would be $315. Does that work for you? Thank you!

   It asks ONLY "Does that work for you?" and ends "Thank you!". The day-before line and the cash line are left out:
   they belong in the follow-up once the customer agrees (acknowledgment.mjs). A customer never reads "barn". The
   approved texts that were sent (Ms. Jullingham, 11/3; the planned Mr. Brown first contact) are the wording. */
export const STORAGE_TOWN = 'Ball Ground';
export const FEE_QUESTION = 'Does that work for you?';
export const FEE_THANKS = 'Thank you!';

/* THE DRIVE IN PLAIN WORDS, from the measured one-way road minutes (order_distance_quotes.road_minutes).
     under an hour     the minute itself, rounded to a whole minute       46 -> "about a 46-minute drive"
     an hour           exactly 60 once rounded                           60 -> "about an hour's drive"
     past an hour      rounded to the NEAREST 5 minutes (2.5 rounds up)  79, 80 -> "about a 1 hour and 20 minute drive"
                                                                         92 -> "about a 1 hour and 30 minute drive"
                       a whole number of hours reads as hours            120 -> "about a 2-hour drive"
                                                                         125 -> "about a 2 hour and 5 minute drive"
   Past an hour the minutes are a range anyway (traffic, the map's own estimate), so five-minute steps say what is
   true without pretending to the minute; 61 and 62 read as "an hour". Null when the minutes are unknown. */
export function driveWords(minutes) {
  const m0 = Number(minutes);
  if (minutes === null || minutes === undefined || minutes === '' || !Number.isFinite(m0) || m0 <= 0) return null;
  let m = Math.round(m0);
  if (m > 60) m = Math.round(m / 5) * 5;
  if (m < 60) return 'about a ' + m + '-minute drive';
  if (m === 60) return 'about an hour\'s drive';
  const h = Math.floor(m / 60), r = m % 60;
  if (!r) return 'about a ' + h + '-hour drive';
  /* "a 2 hour and 5 minute drive": a measure in front of a noun stays singular, as in the owner's own text. */
  return 'about a ' + h + ' hour and ' + r + ' minute drive';
}

/* "Our firewood storage is in Ball Ground, which is about a 46-minute drive from your home." When the minutes are not
   known (a fee is only ever offered on a measured drive, so this is a caller that passed none) it still says where the
   wood is, and that the drive is past the free area. */
export function storageSentence(minutes) {
  const w = driveWords(minutes);
  return 'Our firewood storage is in ' + STORAGE_TOWN + ', which is ' +
    (w || 'more than a ' + FREE_MINUTES + '-minute drive') + ' from your home.';
}

/* Whole dollars read like a person wrote them ("$20", not "$20.00"); cents only when there are some. */
export function feeSaid(c) {
  return Math.round(Number(c)) % 100 === 0 ? '$' + Math.round(Number(c)) / 100 : money(c);
}

/* THE FEE SENTENCE, ONE COPY (operator-release-b-3, worded by fee-text-1). The confirmation that carries a fee and
   the fee sheet's own text both say it, word for word, so a customer told the fee in the confirmation is told exactly
   what the fee text would have told them. `totalCents` is null when the wood has no price yet, and then no total is
   said. `minutes` is the measured one-way drive. It ends at the fee: the question and the thanks are added by the
   caller (feeAskTail), so the confirmation and the fee text close the same way. */
export function feeQuoteSentence({ feeCents, totalCents = null, minutes = null }) {
  if (feeCents === null || feeCents === undefined || !Number.isFinite(Number(feeCents))) return null;
  const totalPart = totalCents === null || totalCents === undefined
    ? '' : ' and your total would be ' + feeSaid(totalCents);
  return storageSentence(minutes) + ' Delivery is free within ' + FREE_MINUTES + ' minutes, so there is a ' +
    feeSaid(feeCents) + ' long-distance fee' + totalPart + '.';
}
/* The one question and the thanks that end every first fee text. */
export const feeAskTail = () => FEE_QUESTION + ' ' + FEE_THANKS;

/* The fee sentence as it appears inside any text (the copy check strips it before looking for ruled-out words; it says
   "work for you" on purpose). The older wording (before 11/3) is matched too, so a text saved or sent in it still reads
   as the owner's own sentence. */
export const FEE_SENTENCE_RE = new RegExp(
  '(?:Our firewood storage is in ' + STORAGE_TOWN + ', which is [^.!?]*? from your home\\. Delivery is free within \\d+ minutes, ' +
    'so there is a \\$[\\d,]+(?:\\.\\d{2})? long-distance fee(?: and your total would be \\$[\\d,]+(?:\\.\\d{2})?)?\\.' +
    '(?: Does that work for you\\?)?' +
  '|Because your address is more than a \\d+-minute drive from (?:us|our barn), [^?]*\\? Just reply YES and we will get you on the schedule\\.)');

/* THE OLD UNADDRESSED SENTENCE, NOW THE SAME WORDS (fee-text-1). distance.js's decision sheet hands Bray a message to
   copy (`customer_message`); it used to be a separate "Thanks for your order. Your address is more than a 45-minute
   drive from us..." sentence. It is now the fee sentence above with the one question and the thanks, so every first
   fee text says the drive from Ball Ground. Null without a fee or a total, as before. */
export function customerMessage({ surchargeCents, totalCents, minutes = null }) {
  if (surchargeCents === null || surchargeCents === undefined ||
      totalCents === null || totalCents === undefined) return null;
  return feeQuoteSentence({ feeCents: surchargeCents, totalCents, minutes }) + ' ' + feeAskTail();
}

/* THE SAME WORDS, ADDRESSED AND SIGNED (OS1, owner rule 2026-09-25). Greeted by the customerSalutation rule and
   introduced by whoever is signed in. No usable name, no draft: the sheet says CUSTOMER LAST NAME NEEDED instead. */
export function customerFeeText({ surchargeCents, totalCents, customerName, title = null, actor = null, minutes = null }) {
  const body = customerMessage({ surchargeCents, totalCents, minutes });
  if (!body) return null;
  const who = salutationOrNull(customerName, { title });
  if (!who) return null;
  return withoutEmDash('Hi ' + who + ', ' + senderPhrase(actor) + ' ' + body);
}

/* THE FEE TEXT LYLE SENDS (delivery-fee-economics-1, worded by fee-text-1). The fee in it is the POLICY's figure (or
   the quoted one Bray changed with a reason); Lyle does not price anything. Greeting by the existing
   customerSalutation rule, signed by whoever is signed in, no em dash. A first-name-only customer reads "Hi Colin";
   no usable name at all is LAST NAME NEEDED (null), never an invented one. `total` is null when the wood has no price
   yet, and then the text says no total rather than inventing one. `minutes` is the measured drive from Ball Ground.

     Hi Ms. Jullingham, this is <sender> with High School Firewood. Our firewood storage is in Ball Ground, which is about a
     1 hour and 20 minute drive from your home. Delivery is free within 45 minutes, so there is a $70 long-distance fee
     and your total would be $179. Does that work for you? Thank you! */
export function feeQuoteText({ feeCents, totalCents = null, customerName, title = null, actor = null, minutes = null }) {
  const sentence = feeQuoteSentence({ feeCents, totalCents, minutes });
  if (!sentence) return null;
  const who = salutationOrNull(customerName, { title });
  if (!who) return null;
  return withoutEmDash('Hi ' + who + ', ' + senderPhrase(actor) + ' ' + sentence + ' ' + feeAskTail());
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
