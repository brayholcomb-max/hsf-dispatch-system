/* FROM A REVIEW TO A DRIVER'S $5 (P5B, 2026-09-20)
 *
 * THE BUSINESS RULE (owner, 2026-10-11; it replaces "a review that independently names the driver").
 *
 *   A review LINKED TO A DELIVERED ORDER earns the driver who actually delivered it $5, once, when it is
 *   FIVE STARS. The review does not have to name the driver, and it does not need any text: the customer's
 *   review of a delivery the driver was on is the credit. (Reviewer names on Google can differ from the
 *   order: Kathryn Morland = Kathryn Hillingham. That is the match's job, below, not the driver's.)
 *
 *     LINKED     the match is CONFIDENT: a person confirmed it, the sheet named the customer, or the phone matched
 *                exactly. A POSSIBLE match (the names line up and nothing else does) still needs a person to
 *                confirm it first. Paying on a name match alone is the one thing that never happens.
 *     DRIVER     delivered-by truth (delivered-by.mjs) says who did it: CONFIRMED_IN_APP only. ASSIGNED_ONLY is who
 *                was MEANT to take it, UNKNOWN is nobody, and neither pays.
 *     FIVE STARS the rating is the rule. A missing rating is an unknown, not a failure; a 4 does not pay.
 *     ONCE       one bonus per review, kept by the database (UNIQUE index on driver_bonuses.review_match_id).
 *
 * WHAT THIS IS FOR. HSF pays a driver $5 for a five-star review of his delivery. Until now that was a
 * thing somebody worked out by hand. This decides it from evidence, in a chain where every link can
 * refuse: review -> completed delivery -> actual driver -> qualifying rating -> one bonus. A break
 * anywhere stops the chain and says which link broke.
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
/* NAME_AND_DELIVERY_WINDOW (day close-out, owner 2026-10-12): a pasted Google review whose reviewer name is the full name of
   exactly one customer HSF delivered to in the weeks before the review. Google gives a display name and nothing else, so the
   name alone is only POSSIBLE; the name AND a delivery in the review's window, unique, is the second thing that agrees. */
const CONFIDENT_CONFIDENCE = new Set(['OPERATOR_CONFIRMED', 'RELATED_CUSTOMER', 'PHONE_EXACT', 'NAME_AND_DELIVERY_WINDOW']);
/* The names line up and nothing else does. */
const POSSIBLE_CONFIDENCE = new Set(['EXACT_UNIQUE', 'HOUSEHOLD_AND_NAME']);

/* THE BUSINESS RULE, in one place. Five stars earns five dollars. */
export const BONUS_CENTS = 500;
export const QUALIFYING_RATING = 5;

/* WHEN HSF'S OWN BONUS LEDGER BECAME THE RECORD (P5C, 2026-09-20).
 *
 * A review written before this date predates HSF being the place bonuses are decided. The owner
 * may well have handed somebody $5 at the time — the source sheet even has a "5-Star Bonus
 * Paid?" column for exactly that — and on 2026-09-20 every one of its 168 rows was EMPTY, as was
 * "Driver Credited", and `driver_bonuses` held nothing. So HSF does not know that no bonus was
 * paid; it knows NOTHING EITHER WAY, and those are different.
 *
 * Paying from "we have no record" is how somebody gets paid twice. So anything from before this
 * line is ADVISORY — it says what the evidence supports and asks a person to check before money
 * moves. After this line HSF's ledger is authoritative and the UNIQUE index on
 * `driver_bonuses.review_match_id` makes a second bonus impossible. */
export const LEDGER_CUTOVER = '2026-09-20';

export const BONUS_CLASS = {
  AUTOMATIC: 'AUTOMATIC',                 // HSF's ledger covers this period; dedupe is certain
  ADVISORY: 'ADVISORY_VERIFY_BEFORE_PAYING'
};

/* WHAT HSF KNOWS ABOUT WHETHER THIS ONE WAS ALREADY PAID, by hand or otherwise. Every source is
   named, so a person reading the card knows what was actually checked. */
export async function priorPaymentEvidence(db, match) {
  const seen = [];
  const ledger = await db.prepare(
    `SELECT id, status FROM driver_bonuses WHERE review_match_id = ?`)
    .bind(match.id).first().catch(() => null);
  if (ledger) seen.push({ source: 'HSF_LEDGER', detail: 'Already recorded as ' + ledger.status });

  /* The owner's own sheet columns, which exist precisely to record this. */
  const row = await db.prepare(
    `SELECT r.bonus_paid, r.driver_credited FROM review_source_rows r
       JOIN review_events e ON e.source_row_id = r.id
      WHERE e.id = ? LIMIT 1`).bind(match.review_event_id).first().catch(() => null);
  if (row && String(row.bonus_paid || '').trim()) {
    seen.push({ source: 'SOURCE_SHEET', detail: 'The sheet says: ' + String(row.bonus_paid).trim() });
  }
  if (row && String(row.driver_credited || '').trim()) {
    seen.push({ source: 'SOURCE_SHEET', detail: 'Credited to ' + String(row.driver_credited).trim() });
  }
  return {
    known: seen.length > 0,
    already_paid: seen.some((x) => x.source === 'HSF_LEDGER') ||
      seen.some((x) => /yes|paid|true|\bx\b|✓/i.test(x.detail)),
    evidence: seen
  };
}

/* Historical or not — decided by the review's REAL date, never by a confirmation date and never
   by when HSF happened to import it. A review with no real date cannot be shown to be recent,
   so it is treated as historical: the safe direction. */
export function bonusClassFor(event) {
  const basis = String((event && event.review_date_basis) || '').toUpperCase();
  const date = event && event.review_date;
  if (basis === 'REAL' && date && String(date) >= LEDGER_CUTOVER) return BONUS_CLASS.AUTOMATIC;
  return BONUS_CLASS.ADVISORY;
}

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

  /* HISTORICAL OR NOT (P5C). A review from before HSF's ledger existed may already have been
     paid by hand, and HSF has no record either way — so it never creates money on its own. It
     becomes a recommendation with the evidence attached, and a person decides. */
  const klass = bonusClassFor(match);
  let prior = null;
  if (klass === BONUS_CLASS.ADVISORY && db && match && match.id) {
    prior = await priorPaymentEvidence(db, match).catch(() => null);
    if (prior && prior.already_paid) blockers.push('ALREADY_PAID_OR_EARNED');
  }

  return {
    review_match_id: match ? match.id : null,
    bonus_class: klass,
    /* Eligible on the evidence, but not HSF's to pay without a person looking first. */
    needs_human_before_paying: klass === BONUS_CLASS.ADVISORY,
    prior_payment: prior,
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
      'driver confirmed in the app, earns that driver one $' + (BONUS_CENTS / 100) + ' bonus. The review ' +
      'does not have to name the driver. HSF never asks a customer to name a driver and never pays ' +
      'on a name match alone.'
  };
}

/* CREATE THE ONE BONUS, or say why not.
 *
 * `driver_bonuses` has a UNIQUE index on review_match_id, so a second bonus for the same review
 * is refused by the DATABASE rather than by this function remembering to check. The check here
 * exists to give a person a sentence; the index is what makes it true. */
export async function createBonus(db, match, { newId, now, actor = 'operator',
                                               confirmedByPerson = false } = {}) {
  const existing = await db.prepare(
    `SELECT id, status FROM driver_bonuses WHERE review_match_id = ?`)
    .bind(match.id).first().catch(() => null);

  const decision = await bonusDecision(db, match, { existingBonus: existing });
  if (!decision.eligible) return { created: false, bonus_id: existing ? existing.id : null, decision };

  /* A HISTORICAL BONUS IS NEVER CREATED BY MACHINERY. It is created when a person, having been
     shown what HSF does and does not know about whether it was already paid, says to. Without
     that this function refuses and says which question is outstanding. */
  if (decision.needs_human_before_paying && !confirmedByPerson) {
    return { created: false, bonus_id: null, advisory: true,
      decision: { ...decision, eligible: false,
        blockers: decision.blockers.concat('NEEDS_HUMAN_VERIFY_BEFORE_PAYING') } };
  }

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
