/* FROM A REVIEW TO A DRIVER'S $5 (P5B, 2026-09-20)
 *
 * WHAT THIS IS FOR. HSF pays a driver $5 when a real review independently names them. Until now
 * that was a thing somebody worked out by hand. This decides it from evidence, in a chain where
 * every link can refuse: review -> completed delivery -> actual driver -> qualifying rating ->
 * one bonus. A break anywhere stops the chain and says which link broke.
 *
 * WHAT THE AUDIT FOUND, and it shapes everything below. On 2026-09-20 production held 168
 * reviews. NONE of them carried a rating. None carried review text. Every one carried the same
 * `confirmed_date` — the day of the bulk import, not the day anybody reviewed. The sheet's
 * driver_credited, bonus_paid, phone and related_customer columns were empty. Against the 13
 * completed deliveries HSF has recorded, zero reviewer names matched a customer exactly and one
 * matched on surname alone.
 *
 * So the honest output of this module on today's production data is ZERO attributable bonuses,
 * and that is the correct answer rather than a disappointing one. The rules are here, they are
 * tested, and they will produce bonuses the moment the review data carries a rating. Writing a
 * looser rule to make the number non-zero would be paying drivers for a guess.
 *
 * THREE TIERS, AND THE TIER FOR PAYING IS STRICTER THAN THE TIER FOR MATCHING.
 *
 *   CONFIDENT  a person confirmed it, the sheet named the customer, or the phone matched
 *              exactly. Something other than a name agrees.
 *   POSSIBLE   the names line up and nothing else does. Plausible, and not enough to move
 *              money — a person decides. `EXACT_UNIQUE` lives here, even though the matcher is
 *              willing to auto-ACCEPT it, because accepting a match and paying a bonus are
 *              different stakes and two people can share a name.
 *   UNMATCHED  ambiguous, or nothing to go on. Nothing downstream happens.
 *
 * AND THE DRIVER LINK KEEPS P5A'S DISTINCTIONS. A confirmed delivery can attribute a driver.
 * ASSIGNED_ONLY says who was MEANT to deliver it, which is not who did, so it never
 * auto-attributes. UNKNOWN attributes nobody. Downgrading those here would quietly undo the
 * whole point of P5A.
 */
import { deliveredBy, BASIS } from './delivered-by.mjs';

export const TIER = { CONFIDENT: 'CONFIDENT', POSSIBLE: 'POSSIBLE', UNMATCHED: 'UNMATCHED' };

/* Something other than a name agrees that this review belongs to this delivery. */
const CONFIDENT_CONFIDENCE = new Set(['OPERATOR_CONFIRMED', 'RELATED_CUSTOMER', 'PHONE_EXACT']);
/* The names line up and nothing else does. */
const POSSIBLE_CONFIDENCE = new Set(['EXACT_UNIQUE', 'HOUSEHOLD_AND_NAME']);

/* THE BUSINESS RULE, in one place. Five stars earns five dollars. */
export const BONUS_CENTS = 500;
export const QUALIFYING_RATING = 5;

export function matchTier(match) {
  if (!match || !match.order_id) return TIER.UNMATCHED;
  if (String(match.status || '').toUpperCase() === 'REJECTED') return TIER.UNMATCHED;
  const c = String(match.confidence || '').toUpperCase();
  if (CONFIDENT_CONFIDENCE.has(c)) return TIER.CONFIDENT;
  if (POSSIBLE_CONFIDENCE.has(c)) return TIER.POSSIBLE;
  return TIER.UNMATCHED;
}

export function tierWords(tier) {
  if (tier === TIER.CONFIDENT) return 'Confidently this customer';
  if (tier === TIER.POSSIBLE) return 'Possibly this customer — somebody should confirm';
  return 'Not matched to a delivery';
}

/* CAN THIS REVIEW PAY A DRIVER, AND IF NOT, WHICH LINK BROKE?
 *
 * Returns every blocker rather than the first, because "no rating AND not matched" is a
 * different conversation from "not matched". Nothing here writes anything. */
export async function bonusDecision(db, match, { existingBonus = null } = {}) {
  const blockers = [];
  const tier = matchTier(match);

  if (tier !== TIER.CONFIDENT) {
    blockers.push(tier === TIER.POSSIBLE ? 'MATCH_NEEDS_A_PERSON' : 'NOT_MATCHED_TO_A_DELIVERY');
  }

  /* THE RATING. HSF's rule is a five-star review, and HSF cannot read a star it does not hold.
     A missing rating is NOT a failing rating — it is an unknown, and it is the single reason no
     bonus on production can be decided today. */
  const rating = match && match.rating === null ? null
    : (match && match.rating !== undefined ? Number(match.rating) : null);
  if (rating === null || !Number.isFinite(rating)) blockers.push('NO_RATING_ON_RECORD');
  else if (rating < QUALIFYING_RATING) blockers.push('RATING_DOES_NOT_QUALIFY');

  /* WHO DELIVERED IT — P5A's answer, with P5A's distinctions intact. */
  let attribution = null;
  if (match && match.order_id) {
    attribution = await deliveredBy(db, match.order_id).catch(() => null);
  }
  if (!attribution || attribution.basis === BASIS.UNKNOWN || !attribution.driver_id) {
    blockers.push('NO_DRIVER_ON_RECORD');
  } else if (attribution.basis === BASIS.ASSIGNED) {
    /* The strongest statement HSF can make is who was MEANT to take it. That is not somebody
       to pay a bonus to. */
    blockers.push('DRIVER_ASSIGNED_ONLY_NOT_CONFIRMED');
  }

  if (existingBonus) blockers.push('ALREADY_PAID_OR_EARNED');

  return {
    review_match_id: match ? match.id : null,
    tier,
    tier_words: tierWords(tier),
    rating,
    delivered_by: attribution,
    driver_id: attribution && attribution.basis === BASIS.CONFIRMED ? attribution.driver_id : null,
    driver_name: attribution && attribution.basis === BASIS.CONFIRMED ? attribution.driver_name : null,
    eligible: blockers.length === 0,
    blockers,
    amount_cents: BONUS_CENTS,
    /* Written on the object so the next reader does not have to reconstruct the policy. */
    policy: 'A ' + QUALIFYING_RATING + '-star review, confidently matched to a delivery a ' +
      'driver confirmed in the app, earns one $' + (BONUS_CENTS / 100) + ' bonus. HSF never ' +
      'asks a customer to name a driver and never pays on a name match alone.'
  };
}

/* CREATE THE ONE BONUS, or say why not.
 *
 * `driver_bonuses` has a UNIQUE index on review_match_id, so a second bonus for the same review
 * is refused by the DATABASE rather than by this function remembering to check. The check here
 * exists to give a person a sentence; the index is what makes it true. */
export async function createBonus(db, match, { newId, now, actor = 'operator' } = {}) {
  const existing = await db.prepare(
    `SELECT id, status FROM driver_bonuses WHERE review_match_id = ?`)
    .bind(match.id).first().catch(() => null);

  const decision = await bonusDecision(db, match, { existingBonus: existing });
  if (!decision.eligible) return { created: false, bonus_id: existing ? existing.id : null, decision };

  const id = newId('bon');
  try {
    await db.prepare(
      `INSERT INTO driver_bonuses (id, driver_id, review_match_id, amount_cents, status, created_at)
       VALUES (?, ?, ?, ?, 'EARNED', ?)`
    ).bind(id, decision.driver_id, match.id, BONUS_CENTS, now).run();
  } catch (e) {
    /* THE INDEX WON, WHICH IS THE POINT. Two taps a moment apart both pass the check above and
       both reach here; the UNIQUE index on review_match_id lets exactly one through. Catching it
       turns a race into a plain answer instead of a 500, and keeps the guarantee where it
       belongs — in the database rather than in this function's memory. */
    if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e;
    const now2 = await db.prepare(
      `SELECT id FROM driver_bonuses WHERE review_match_id = ?`).bind(match.id).first().catch(() => null);
    return { created: false, bonus_id: now2 ? now2.id : null,
      decision: { ...decision, eligible: false,
        blockers: decision.blockers.concat('ALREADY_PAID_OR_EARNED') } };
  }

  /* EARNED, NOT PAID. Lyle settles drivers; nothing here sends money. */
  return { created: true, bonus_id: id, decision };
}

/* THE WHOLE PICTURE, for the screen and for a report.
 *
 * Counts only — this is what somebody needs to know before deciding whether the review data is
 * worth fixing, and it answers the question the owner actually asked: how many of these can
 * ever pay anybody. */
export async function attributionAudit(db) {
  const { results: matches = [] } = await db.prepare(
    `SELECT m.*, e.rating AS event_rating, e.review_text, e.reviewer_name
       FROM review_matches m
       LEFT JOIN review_events e ON e.id = m.review_event_id`
  ).all().catch(() => ({ results: [] }));

  const out = {
    reviews: matches.length,
    confident: 0, possible: 0, unmatched: 0,
    with_rating: 0, qualifying_rating: 0, with_text: 0,
    confident_with_confirmed_driver: 0,
    bonus_eligible: 0, bonuses_existing: 0,
    blockers: {}
  };

  const { results: bonuses = [] } = await db.prepare(
    `SELECT review_match_id, id FROM driver_bonuses`).all().catch(() => ({ results: [] }));
  const byMatch = new Map(bonuses.map((b) => [b.review_match_id, b]));
  out.bonuses_existing = bonuses.length;

  for (const m of matches) {
    const row = { ...m, rating: m.rating === null || m.rating === undefined ? m.event_rating : m.rating };
    const tier = matchTier(row);
    if (tier === TIER.CONFIDENT) out.confident++;
    else if (tier === TIER.POSSIBLE) out.possible++;
    else out.unmatched++;

    if (row.rating !== null && row.rating !== undefined) {
      out.with_rating++;
      if (Number(row.rating) >= QUALIFYING_RATING) out.qualifying_rating++;
    }
    if (String(row.review_text || '').trim()) out.with_text++;

    const d = await bonusDecision(db, row, { existingBonus: byMatch.get(m.id) || null });
    if (tier === TIER.CONFIDENT && d.driver_id) out.confident_with_confirmed_driver++;
    if (d.eligible) out.bonus_eligible++;
    for (const b of d.blockers) out.blockers[b] = (out.blockers[b] || 0) + 1;
  }
  return out;
}

/* WHY A NUMBER IS ZERO, in a sentence somebody can act on. A screen that says "0 bonuses" and
   nothing else is indistinguishable from a broken screen. */
export function auditWords(audit) {
  if (!audit || !audit.reviews) return 'No reviews have been imported yet.';
  const bits = [audit.reviews + ' reviews'];
  bits.push(audit.confident + ' confidently matched to a delivery');
  if (audit.possible) bits.push(audit.possible + ' possible, needing a person');
  bits.push(audit.unmatched + ' not matched');
  let why = '';
  if (!audit.with_rating) {
    why = ' No review carries a star rating, so no bonus can be decided at all — the rating is ' +
      'the business rule, and HSF cannot read a star it does not hold.';
  } else if (!audit.bonus_eligible) {
    why = ' Nothing qualifies yet.';
  }
  return bits.join(' · ') + '.' + why;
}
