/* P1 — NO CARD MAY SAY ONLY "SOMETHING IS WRONG" (2026-09-20).
 *
 * The owner's Sunday morning carried "DRIVER ISSUE — Mike Dollingham — Was told not to": a warning
 * built by taking the underscores out of an enum and appending whatever the driver had typed. It
 * named no problem, showed no evidence, said nothing about whether it blocked anything, and
 * offered nothing to do — and it turned out to mean the customer had told the driver not to
 * bother asking for a Google review. Nothing was wrong with anything.
 *
 * The rule this suite holds: every card states the exact problem, the evidence, whether it blocks
 * operations and the one next action — and a card whose problem has stopped being true resolves
 * itself rather than waiting to be dismissed.
 *
 *   node tests/backend/exception-cards.test.mjs
 */
import { describeException } from '../../functions/_lib/exception-cards.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const VAGUE = /^(needs correction|something is wrong|fix this|review this)$/i;
/* A card passes the contract when a person reading it alone knows what happened and what to do. */
function contract(label, card) {
  ok(label + ': says what the problem is', !!card.what && card.what.length > 20 && !VAGUE.test(card.what), card.what);
  ok(label + ': shows its evidence', !!card.evidence && card.evidence.length > 10, card.evidence);
  ok(label + ': answers whether it blocks', typeof card.blocks === 'boolean', card.blocks);
  ok(label + ': either gives an action or is not asking for one',
     card.resolved_now || card.blocks === false || !!card.action_label, card);
  ok(label + ': the headline is not a bare enum', !/^[A-Z_]+$/.test(String(card.title)), card.title);
}

console.log('\n== the real Mike Dollingham card: "Was told not to" ==');
{
  /* Exactly what production held on 2026-09-20. */
  const card = describeException(
    { id: 'exc_1', type: 'DRIVER_ISSUE', severity: 'WARN', message: 'Was told not to',
      customer_name: 'Mike Dollingham' },
    { stop_status: 'COMPLETE', order_status: 'COMPLETED', route_date: '2026-09-19',
      today: '2026-09-20', review_outcome: 'NOT ASKED' });
  ok('it is recognised as a review that was not asked for, not a problem',
     card.resolved_now === true, card);
  ok('  and it says so in words a person can read',
     /did not ask/i.test(card.what) && /review/i.test(card.what), card.what);
  ok('  quoting the reason he gave', /Was told not to/.test(card.evidence), card.evidence);
  ok('  and it no longer shouts', card.severity === 'INFO', card.severity);
  ok('  and does not claim to block anything', card.blocks === false, card.blocks);
  contract('review-not-asked', card);
}

console.log('\n== the same words, when the review WAS asked for, stay a real report ==');
{
  const card = describeException(
    { id: 'exc_2', type: 'DRIVER_ISSUE', severity: 'WARN', message: 'Gate was locked, left at kerb',
      customer_name: 'A Customer' },
    { stop_status: 'COMPLETE', order_status: 'COMPLETED', route_date: '2026-09-19',
      today: '2026-09-20', review_outcome: 'SCANNED' });
  ok('it is not silently resolved', card.resolved_now === false, card);
  ok('  it quotes the driver rather than paraphrasing him',
     /Gate was locked/.test(card.what), card.what);
  ok('  and it is honest that HSF cannot classify it',
     /cannot tell/i.test(card.evidence), card.evidence);
  contract('driver-reported', card);
}

console.log('\n== the real Surya Bullingham card: re-approve a route for a day already delivered ==');
{
  const card = describeException(
    { id: 'exc_3', type: 'ORDER_CHANGED_AFTER_APPROVAL', severity: 'WARN',
      message: 'Changed after approval: time_window, time_commitment — re-approve the route',
      customer_name: 'Surya Bullingham' },
    { stop_status: 'COMPLETE', order_status: 'COMPLETED', route_date: '2026-09-19',
      today: '2026-09-20' });
  ok('a route change on a delivered day resolves itself', card.resolved_now === true, card);
  eq('  because the delivery already happened', card.resolve_because, 'ALREADY_DELIVERED');
  ok('  and it stops demanding a re-approval', !card.action, card);
  contract('order-changed-past', card);
}

console.log('\n== the same change BEFORE the delivery is a real blocker with a real button ==');
{
  const card = describeException(
    { id: 'exc_4', type: 'ORDER_CHANGED_AFTER_APPROVAL', severity: 'WARN',
      message: 'Changed after approval: address', customer_name: 'A Customer' },
    { stop_status: 'PENDING', order_status: 'ASSIGNED', route_date: '2026-09-26',
      today: '2026-09-20' });
  ok('it stays open', card.resolved_now === false, card);
  ok('  it explains the consequence — the phone has the old version',
     /phone/i.test(card.what) && /old/i.test(card.what), card.what);
  ok('  it says it blocks', card.blocks === true, card.blocks);
  eq('  and the action is the screen that fixes it', card.action, 'go-routes');
  contract('order-changed-future', card);
}

console.log('\n== an unmapped kind is still not allowed to be a bare enum ==');
{
  const card = describeException(
    { id: 'exc_5', type: 'SOMETHING_NEW', severity: 'WARN', message: 'wheel came off',
      customer_name: 'A Customer' }, { today: '2026-09-20' });
  ok('it names the customer and quotes what was said',
     /A Customer/.test(card.what) && /wheel came off/.test(card.what), card.what);
  contract('unmapped', card);
}

console.log('\n== a card with no message at all still explains itself ==');
{
  const card = describeException(
    { id: 'exc_6', type: 'DAMAGE', severity: 'CRITICAL', message: '', customer_name: 'A Customer' },
    { today: '2026-09-20' });
  contract('no-message', card);
  ok('  and keeps its severity', card.severity === 'CRITICAL', card.severity);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
