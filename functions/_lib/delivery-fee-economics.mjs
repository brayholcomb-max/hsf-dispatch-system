/* LONG-DISTANCE ECONOMICS: WHAT THE QUOTES TAUGHT (delivery-fee-economics-1).
 *
 * THE OBJECTIVE IS EXPECTED CONTRIBUTION PROFIT, not the highest fee and not the most sales. A fee
 * that loses the order can earn less than a smaller fee that keeps it. The only way to know is to
 * record every fee that was put to a customer, what the customer did, and look.
 *
 *     expected contribution(fee) = P(accept | fee, cohort) x (order contribution + fee - incremental cost)
 *
 * WHAT IS MEASURED NOW:
 *   P(accept | fee, cohort)   observed: accepted / (accepted + declined the fee + declined the total)
 *   order contribution        the wood's price minus a configured wood cost (default $0: wood is often free)
 *   fee                       the quoted fee
 *   incremental cost          an ESTIMATE: the driver's paid time for the extra minutes, there and back,
 *                             once per trip, at the configured hourly pay. No mileage: not reimbursed.
 *
 * WHAT IS NOT MEASURED YET: the capacity a long trip uses up (what else that truck-hour could have
 * delivered). The slot exists and is 0, and the view says so.
 *
 * WHAT COUNTS AS A DECISION. Accepted, declined the fee, declined the total price. A customer who
 * declined for another reason, cancelled for another reason, or never answered did not tell HSF
 * anything about THIS fee, so none of them is counted as a lost sale to the fee. NO_RESPONSE is
 * reported on its own line and is never fee-lost.
 *
 * NEVER AUTOMATIC. Under the evidence limit a cohort says LOW EVIDENCE and offers no advice; above it
 * the best observed fee is shown as a RECOMMENDATION only. Nothing here changes the policy. */

export const COHORTS = [
  { key: '46-55', label: '46 to 55 min', lo: 46, hi: 55 },
  { key: '56-65', label: '56 to 65 min', lo: 56, hi: 65 },
  { key: '66-75', label: '66 to 75 min', lo: 66, hi: 75 },
  { key: '76-90', label: '76 to 90 min', lo: 76, hi: 90 },
  { key: '90+', label: 'Over 90 min', lo: 91, hi: Infinity }
];

export const cohortOf = (minutes) => {
  const m = Math.round(Number(minutes));
  return COHORTS.find((c) => m >= c.lo && m <= c.hi) || null;
};

const DECIDED = ['ACCEPTED', 'DECLINED_FEE', 'DECLINED_TOTAL'];
const sum = (a, f) => a.reduce((n, x) => n + (Number(f(x)) || 0), 0);
const mean = (a, f) => (a.length ? sum(a, f) / a.length : null);
const round = (n) => (n === null || n === undefined ? null : Math.round(n));

function contributionOf(q) {
  const order = (Number(q.subtotal_cents) || 0) - (Number(q.wood_cost_cents) || 0);
  return order + (Number(q.quoted_fee_cents) || 0) - (Number(q.estimated_cost_cents) || 0);
}

/* `rows` are delivery_fee_quotes rows. `policy` supplies the evidence limits. */
export function economics(rows, policy) {
  const list = Array.isArray(rows) ? rows : [];
  const minEvidence = Number(policy && policy.min_evidence) || 20;
  const minLevel = Number(policy && policy.min_level_evidence) || 5;
  const by = (o) => list.filter((q) => q.outcome === o);
  const accepted = by('ACCEPTED');
  const decided = list.filter((q) => DECIDED.includes(q.outcome));

  const totals = {
    quotes: list.length,
    /* STILL WAITING means a customer who has not answered an order that is still open. A fee text on an order that was
       delivered before anyone answered (the fee was waived at delivery: nobody was asked to pay it) is closed as
       DELIVERED_BEFORE_ANSWER (migration 0101). It is neither waiting nor a decision: its own line, and never a decline, a
       no-response or a lost sale (5.0H.120.6/7). */
    open: list.filter((q) => !q.outcome).length,
    delivered_before_answer: by('DELIVERED_BEFORE_ANSWER').length,
    accepted: accepted.length,
    declined_fee: by('DECLINED_FEE').length,
    declined_total: by('DECLINED_TOTAL').length,
    declined_other: by('DECLINED_OTHER').length,
    no_response: by('NO_RESPONSE').length,
    cancelled_other: by('CANCELLED_OTHER').length,
    decided: decided.length,
    acceptance_pct: decided.length ? Math.round((accepted.length / decided.length) * 1000) / 10 : null,
    fees_agreed_cents: sum(accepted, (q) => q.quoted_fee_cents),
    avg_fee_cents: round(mean(list, (q) => q.quoted_fee_cents)),
    avg_minutes: list.length ? Math.round(mean(list, (q) => q.one_way_minutes) * 10) / 10 : null,
    estimated_contribution_cents: sum(accepted, contributionOf),
    overridden: list.filter((q) => Number(q.overridden) === 1).length,
    by_service_mode: {
      STACK: list.filter((q) => q.service_mode === 'STACK').length,
      DUMP: list.filter((q) => q.service_mode === 'DUMP').length
    }
  };

  const cohorts = COHORTS.map((c) => {
    const rs = list.filter((q) => cohortOf(q.one_way_minutes) === c);
    const dec = rs.filter((q) => DECIDED.includes(q.outcome));
    const acc = rs.filter((q) => q.outcome === 'ACCEPTED');
    const low = dec.length < minEvidence;
    const out = {
      key: c.key, label: c.label, quotes: rs.length, decided: dec.length, accepted: acc.length,
      acceptance_pct: dec.length ? Math.round((acc.length / dec.length) * 1000) / 10 : null,
      no_response: rs.filter((q) => q.outcome === 'NO_RESPONSE').length,
      low_evidence: low, evidence_needed: minEvidence,
      levels: [], recommendation: null, recommendation_note: null
    };
    if (low) {
      out.recommendation_note = 'LOW EVIDENCE: ' + dec.length + ' of ' + minEvidence + ' decided quotes. No advice yet.';
      return out;
    }
    const fees = [...new Set(dec.map((q) => Number(q.quoted_fee_cents)))].sort((a, b) => a - b);
    const avgOrder = mean(dec, (q) => (Number(q.subtotal_cents) || 0) - (Number(q.wood_cost_cents) || 0));
    const avgCost = mean(dec, (q) => q.estimated_cost_cents);
    out.levels = fees.map((fee) => {
      const at = dec.filter((q) => Number(q.quoted_fee_cents) === fee);
      const ac = at.filter((q) => q.outcome === 'ACCEPTED').length;
      const p = at.length ? ac / at.length : null;
      const enough = at.length >= minLevel;
      return {
        fee_cents: fee, decided: at.length, accepted: ac,
        acceptance_pct: p === null ? null : Math.round(p * 1000) / 10,
        enough_evidence: enough,
        expected_contribution_cents: enough && p !== null ? Math.round(p * (avgOrder + fee - avgCost)) : null
      };
    });
    const usable = out.levels.filter((l) => l.enough_evidence);
    if (usable.length < 2) {
      out.recommendation_note = 'Only ' + usable.length + ' fee level has ' + minLevel + ' or more decided quotes, so there is nothing to compare yet.';
    } else {
      const best = usable.reduce((a, b) => (b.expected_contribution_cents > a.expected_contribution_cents ? b : a));
      out.recommendation = { fee_cents: best.fee_cents, expected_contribution_cents: best.expected_contribution_cents, applied: false };
      out.recommendation_note = 'RECOMMENDATION ONLY. The policy is never changed automatically.';
    }
    return out;
  });

  return {
    totals, cohorts,
    capacity_cost_cents: 0,
    capacity_note: 'Capacity and opportunity cost: not measured yet.',
    estimate_note: 'Contribution is an ESTIMATE: wood price minus the configured wood cost, plus the fee, minus the driver time for the extra minutes. Mileage is not reimbursed so it is not counted.',
    decided_note: 'A decision is a customer who accepted, declined the fee or declined the total. No response, another reason and cancellations are not counted against the fee.',
    min_evidence: minEvidence, min_level_evidence: minLevel
  };
}
