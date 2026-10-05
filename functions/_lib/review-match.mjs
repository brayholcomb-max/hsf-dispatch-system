/* Connecting a Google reviewer to an HSF customer.

   A Google review gives you a display name and nothing else. The master
   "Reviewed Customers" sheet is where the owner works out who that actually
   was, and it fills in over time — a name today, a phone next week, the
   household context after that.

   So matching is an EVIDENCE HIERARCHY, strongest first, and it is explicit
   about what it does not know:

     1. a decision an Operator already made          — never overridden
     2. a stated related customer / order reference  — the owner wrote it down
     3. an exact phone match                         — the strongest automatic signal
     4. household context plus name evidence         — good, not certain
     5. an exact reviewer/customer name match        — the old behaviour
     6. otherwise NEEDS REVIEW                       — say so rather than guess

   Three rules that never bend:

   * A PHONE IS NEVER INVENTED. If the sheet has no phone and no order match
     supplies one, there is no phone, and no thank-you can be offered.
   * A SHARED SURNAME OR ADDRESS DOES NOT MAKE TWO PEOPLE THE SAME PERSON. Two
     adults in one household can both review, and each is their own opportunity.
     Household context RAISES confidence; it never collapses identities.
   * AN AMBIGUOUS MATCH NEVER CREDITS A BONUS. It becomes a task for a person. */

import { salutationOrNull, customerGreeting } from './customer-name.mjs';
import { normalizePhone, normalizeAddress, lastNameOf } from './canonical.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const CONFIDENCE = [
  'OPERATOR_CONFIRMED', 'RELATED_CUSTOMER', 'PHONE_EXACT',
  'HOUSEHOLD_AND_NAME', 'EXACT_UNIQUE', 'AMBIGUOUS', 'NO_CANDIDATE'
];

/* Confidence levels we are willing to act on without asking a human. */
const AUTO_MATCH = new Set(['OPERATOR_CONFIRMED', 'RELATED_CUSTOMER', 'PHONE_EXACT', 'EXACT_UNIQUE']);

/* Strength ordering, so a later poll cannot demote a stronger decision. */
const STRENGTH = CONFIDENCE.reduce((m, c, i) => { m[c] = CONFIDENCE.length - i; return m; }, {});

export function isStronger(next, current) {
  return (STRENGTH[next] || 0) > (STRENGTH[current] || 0);
}

export function normalizeName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/* Decide, from everything known, who this reviewer is.

   `candidates` are completed deliveries. `evidence` is what the sheet says. */
export function decideMatch({ review, evidence = {}, candidates = [], existingMatch = null }) {
  const out = {
    status: 'NEEDS_REVIEW',
    confidence: 'NO_CANDIDATE',
    candidate: null,
    reasons: [],
    considered: candidates.length
  };

  /* 1. A person already decided. Nothing automatic gets to undo that. */
  if (existingMatch && existingMatch.status === 'MATCHED' && existingMatch.resolved_by) {
    out.status = 'MATCHED';
    out.confidence = 'OPERATOR_CONFIRMED';
    out.candidate = {
      order_id: existingMatch.order_id,
      route_stop_id: existingMatch.route_stop_id,
      driver_id: existingMatch.driver_id
    };
    out.reasons.push('An Operator already confirmed this match; automatic evidence cannot change it.');
    return out;
  }

  const reviewerNorm = normalizeName(review.reviewer_name);

  /* 2. The owner wrote down which customer it was. */
  const related = normalizeName(evidence.related_customer);
  if (related) {
    const hits = candidates.filter((c) => normalizeName(c.customer_name) === related);
    if (hits.length === 1) {
      out.status = 'MATCHED';
      out.confidence = 'RELATED_CUSTOMER';
      out.candidate = hits[0];
      out.reasons.push('The review sheet names the customer as "' + evidence.related_customer + '".');
      return out;
    }
    if (hits.length > 1) {
      out.confidence = 'AMBIGUOUS';
      out.reasons.push('The sheet names "' + evidence.related_customer +
        '" but ' + hits.length + ' completed deliveries match that name.');
      return out;
    }
    out.reasons.push('The sheet names "' + evidence.related_customer +
      '", which does not match any completed delivery yet.');
  }

  /* 3. A phone number is the strongest thing a machine can be sure of — but
        only one that was actually recorded. */
  const phone = normalizePhone(evidence.phone || '');
  if (phone) {
    const hits = candidates.filter((c) => normalizePhone(c.phone || '') === phone);
    if (hits.length === 1) {
      out.status = 'MATCHED';
      out.confidence = 'PHONE_EXACT';
      out.candidate = hits[0];
      out.reasons.push('The phone number on the review sheet matches this delivery exactly.');
      return out;
    }
    if (hits.length > 1) {
      out.confidence = 'AMBIGUOUS';
      out.reasons.push('That phone number matches ' + hits.length + ' completed deliveries.');
      return out;
    }
  }

  /* 4. Household context plus a name signal. Good evidence, not proof — so it
        is surfaced for confirmation rather than acted on silently. */
  const addr = normalizeAddress(evidence.address_context || '');
  const surname = normalizeName(evidence.last_name || lastNameOf(review.reviewer_name || ''));
  if (addr) {
    const sameHouse = candidates.filter((c) => normalizeAddress(c.address || '') === addr);
    if (sameHouse.length) {
      const nameAlso = sameHouse.filter((c) => {
        const cn = normalizeName(c.customer_name);
        return cn === reviewerNorm || (surname && normalizeName(lastNameOf(c.customer_name)) === surname);
      });
      if (nameAlso.length === 1) {
        out.status = 'NEEDS_REVIEW';
        out.confidence = 'HOUSEHOLD_AND_NAME';
        out.candidate = nameAlso[0];
        out.reasons.push('Same household as this delivery, and the names agree. ' +
          'Confirm it — a shared address and surname can still be a different adult, ' +
          'and that person is their own review opportunity.');
        return out;
      }
      out.confidence = 'AMBIGUOUS';
      out.reasons.push(sameHouse.length + ' completed deliver(ies) at that address, ' +
        'but the name evidence does not single one out.');
      return out;
    }
  }

  /* 5. The old rule, kept: an exact, unique customer-name match. */
  const exact = candidates.filter((c) => normalizeName(c.customer_name) === reviewerNorm);
  if (exact.length === 1) {
    out.status = 'MATCHED';
    out.confidence = 'EXACT_UNIQUE';
    out.candidate = exact[0];
    out.reasons.push('The reviewer name matches exactly one completed delivery.');
    return out;
  }
  if (exact.length > 1) {
    out.confidence = 'AMBIGUOUS';
    out.reasons.push(exact.length + ' completed deliveries share that name.');
    return out;
  }

  out.confidence = 'NO_CANDIDATE';
  out.reasons.push('Nothing links this reviewer to a completed delivery yet.');
  return out;
}

export function shouldAutoMatch(confidence) {
  return AUTO_MATCH.has(confidence);
}

/* A thank-you can only be offered when we know who to send it to. A guessed
   number is worse than no thank-you: it texts a stranger. */
export function canThank({ match, phone }) {
  if (!match || match.status !== 'MATCHED') return false;
  return !!normalizePhone(phone || '');
}

/* MR. + LAST NAME (owner rule 2026-09-25). Null when the name has no usable last name; the
   thank-reviewer list then shows CUSTOMER LAST NAME NEEDED instead of a draft. */
const hiTo = (name, title = null) => {
  const who = salutationOrNull(name, { title });
  return who ? customerGreeting(name, { title }) + ', ' : null;
};

/* The owner's own wording, for a review that was positive or neutral.
   Signed by whoever is signed in (5.0H.67) — a customer replying to a thank-you
   is replying to a person, not to a company. */
export function thankYouText(name, actor = null, title = null) {
  const hi = hiTo(name, title);
  if (!hi) return null;
  return hi + senderPhrase(actor) + ' Thank you so much for ' +
    'taking the time to leave us a review. We really appreciate your support of our business ' +
    'and our high school crew!';
}

/* A poor review gets a different message and a different task. Sending the
   cheerful template to someone who just said the delivery went badly is worse
   than saying nothing at all. */
export function serviceFollowUpText(name, actor = null, title = null) {
  const hi = hiTo(name, title);
  if (!hi) return null;
  /* THIS ONE ALREADY SAID "I". A service-recovery text that says "I read it"
     and then introduces itself as a company is the worst of both — a personal
     apology from nobody in particular. */
  /* NO EM DASH (owner rule): "feedback — I read it" is now two clauses joined by a comma. */
  return hi + senderPhrase(actor) + ' Thank you for taking the ' +
    'time to leave us feedback. I read it, and I would like to make it right. ' +
    'Could I give you a call?';
}

export function isCritical(review) {
  const r = Number(review && review.rating);
  return Number.isFinite(r) && r > 0 && r <= 3;
}
