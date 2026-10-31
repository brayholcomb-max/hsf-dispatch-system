/* WHO MAY BE ASKED FOR A REVIEW, AND WHO OWES A THANK-YOU (day-after-1, 2026-10-11).
 *
 * CL1.1's three-message conversation (check-in, "would you be willing?", then the link after a yes) is gone.
 * The owner's decision: ONE neutral request that carries the link, offered right after the day-after
 * check-in, never held for a positive reply, with no incentive and no star request. This suite proves
 * eligibility, and it proves the thing that matters most: what decides it is the state of the WORK
 * (an unresolved issue, already reviewed, already sent), never what the customer said.
 *
 * Removed with the three-step conversation, and why each is obsolete (the behaviour no longer exists):
 *   permission ask text / permissionText ......... there is no permission message any more
 *   link text after a yes / linkText ............. the link travels in the one request
 *   PERMISSION_YES / PERMISSION_NO / LINK_SENT ... no yes/no round trip; the server no longer refuses a
 *                                                  link "without a yes" (there is no such step)
 *   WAITING_ON_CHECK_IN, CHECK_IN_GRACE_DAYS ..... the request follows the check-in being DONE in the
 *                                                  same sitting; there is no 3-day silence timer
 *   NO_ANSWER_DAYS / NO_ANSWER ................... nothing waits on an answer, so nothing times out
 *   ASKED_THE_OLD_WAY ............................ REVIEW_REQUEST_SENT now simply means "sent"
 *
 *   node tests/backend/review-consent.test.mjs
 */
import { readFileSync } from 'node:fs';
import { freshDb, ins } from './_memory-db.mjs';
import { reviewStageFor, thankYouStateFor, inPersonContext, inPersonRead, STAGES, reviewLinkRead, linkSentContext,
         REVIEW_REQUEST_SENT, REVIEW_NOT_NOW, REVIEW_ALREADY_REVIEWED, THANK_YOU_SENT }
  from '../../functions/_lib/review-consent.mjs';
import { reviewRequestText, REVIEW_LINK } from '../../functions/_lib/review-request.mjs';
import { followUpFor, STEPS, OUTCOMES, FOLLOW_UP_SENT } from '../../functions/_lib/customer-follow-up.mjs';
import { recordCommunication } from '../../functions/_lib/comms.mjs';
import { resolveRecovery, RESOLUTIONS } from '../../functions/_lib/service-recovery-close.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const DAY = '2031-05-17', TODAY = '2031-05-19', TS = '2031-05-17T20:00:00.000Z';
function world({ status = 'COMPLETED' } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Bowman Hart', phone: '(555) 010-0001', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Dana Fields', canonical_key: 'ord_1', phone: '(555) 020-3000', service: 'STACKED',
    amount_due_cents: 29500, order_status: status, planned_date: DAY, requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION',
    created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0, status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'completion_events', { event_id: 'ce_1', route_stop_id: 'stp_1', event_type: 'COMPLETE', event_payload_json: '{}',
    client_created_at: DAY + 'T18:00:00.000Z', server_received_at: DAY + 'T18:00:01.000Z' });
  return { raw, db };
}
const stateOf = async (db) => followUpFor(db, await db.prepare(`SELECT * FROM orders WHERE id = 'ord_1'`).first(), { today: TODAY, actor: 'BRAY' });
const say = (db, type, extra = {}) => recordCommunication(db, { orderId: 'ord_1', type, channel: 'SMS', actorId: 'BRAY', ...extra });

console.log('\n== 1-4. the one request: its words and its one link ==');
{
  const t = reviewRequestText();
  eq('1. the words are Lyle\'s (followup-seq-2), finished', t,
    "Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? Thank you!\n\n" + REVIEW_LINK);
  eq('2. the link is the canonical one', REVIEW_LINK, 'https://g.page/r/CfjM3MezTkQxEBM/review');
  eq('3. and it appears exactly once', t.split(REVIEW_LINK).length - 1, 1);
  ok('4. no star request, no incentive, no content request, no em dash, no placeholder',
    !/star|rating|five|5\b|discount|free|bonus|\$|coupon|gift|mention|driver|—|\[|\]|<|>|\{|\}/i.test(t.replace(REVIEW_LINK, '')), t);
}

console.log('\n== 5-9. eligible unless: reviewed, declined in person, already sent, an issue is open ==');
{
  const base = { delivered: true, today: TODAY };
  eq('5. a delivered customer is eligible', reviewStageFor(base).stage, STAGES.REQUEST_DUE);
  eq('6. an Operator\'s ALREADY REVIEWED stops it', reviewStageFor({ ...base, reviewedMark: true }).stage, STAGES.ALREADY_REVIEWED);
  eq('   a MATCHED review stops it', reviewStageFor({ ...base, matchedReview: { review_event_id: 'r1', rating: 5 } }).stage, STAGES.ALREADY_REVIEWED);
  eq('   the driver recording "already reviewed" at the door stops it', reviewStageFor({ ...base, driverReview: { outcome: 'ALREADY REVIEWED' } }).stage, STAGES.ALREADY_REVIEWED);
  eq('7. a customer who declined when the driver asked is not asked', reviewStageFor({ ...base, driverReview: { outcome: 'ASKED', detail: 'NO_COMMIT' } }).stage, STAGES.DECLINED_IN_PERSON);
  eq('8. a request already sent is not sent again', reviewStageFor({ ...base, requestSent: true }).stage, STAGES.REQUEST_SENT);
  eq('9. an open issue pauses it', reviewStageFor({ ...base, issueOpen: true }).stage, STAGES.ISSUE_OPEN);
  eq('   an undelivered order has no request', reviewStageFor({ delivered: false, today: TODAY }).stage, STAGES.NOT_DELIVERED);
  eq('   NOT NOW holds it until the day it names', [reviewStageFor({ ...base, notNowUntil: '2031-05-20' }).stage, reviewStageFor({ ...base, notNowUntil: TODAY }).stage],
    [STAGES.NOT_NOW, STAGES.REQUEST_DUE]);
}

console.log('\n== 10-12. the driver asking in person is CONTEXT, never a block ==');
{
  const base = { delivered: true, today: TODAY };
  for (const d of ['SCANNED', 'NEEDS_LINK', '']) {
    eq('10. asked in person (' + (d || 'no detail') + ') does not block the request',
      reviewStageFor({ ...base, driverReview: { outcome: 'ASKED', detail: d } }).stage, STAGES.REQUEST_DUE);
  }
  eq('11. the context reads as a sentence', inPersonContext({ outcome: 'ASKED', detail: '' }, { driverFirstName: 'Silas', whenWords: 'yesterday' }), 'Silas asked in person yesterday.');
  eq('    never naming a driver HSF does not know', inPersonContext({ outcome: 'ASKED', detail: '' }, { whenWords: 'yesterday' }), 'The driver asked in person yesterday.');
  eq('    and nothing when the driver did not ask or the customer declined',
    [inPersonContext({ outcome: 'NOT ASKED' }, {}), inPersonContext({ outcome: 'ASKED', detail: 'NO_COMMIT' }, {})], [null, null]);
  eq('12. declined is the one ASKED answer that is read as a no', [inPersonRead({ outcome: 'ASKED', detail: 'NO_COMMIT' }).declined, inPersonRead({ outcome: 'ASKED', detail: 'SCANNED' }).declined], [true, false]);
}

console.log('\n== 13-16. what opens the request is the work, never the words ==');
{
  /* A customer who said nothing at all. */
  const { db } = world();
  await say(db, FOLLOW_UP_SENT);
  /* followup-seq-2 (Lyle 2026-10-21): the review ask goes only after a happy answer; until then they WAIT on the list. */
  const waiting = await stateOf(db);
  eq('13. a customer who has not answered yet waits for their answer: still listed, no review words', [waiting.step, waiting.awaiting_answer, waiting.text],
    [STEPS.REVIEW_REQUEST, true, null]);
  /* no-reply-1 (Lyle 2026-10-27): "Did not respond" ends it: no review ask, off the list for good. */
  await say(db, OUTCOMES.NO_REPLY);
  const quiet = await stateOf(db);
  eq('    Did not respond: off the list for good, no review words', [quiet.step, quiet.hold, quiet.text], [null, 'NO_REPLY', null]);

  /* A customer who reported a problem: the request waits on the work, not on the mood. */
  const { raw: raw2, db: db2 } = world();
  ins(raw2, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_1', original_date: DAY, reason: 'Stacking was not finished.',
    status: 'OPEN', pricing_treatment: 'UNRESOLVED', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  await say(db2, FOLLOW_UP_SENT);
  await say(db2, OUTCOMES.PROBLEM);
  const blocked = await stateOf(db2);
  eq('14. while HSF owes them something, nobody asks about a review', [blocked.step, blocked.hold], [null, 'OPEN_SERVICE_ISSUE']);
  await resolveRecovery(db2, { id: 'rec_1', resolution: RESOLUTIONS.RESOLVED_WITH_CUSTOMER, actor: 'BRAY', now: TS });
  const after = await stateOf(db2);
  eq('15. once it is settled they are back, asking how they answered', [after.step, after.awaiting_answer], [STEPS.REVIEW_REQUEST, true]);
  eq('    and still not sent by itself', after.review_sent_at, null);

  /* And the eligibility never reads an outcome. */
  const src = readFileSync(new URL('../../functions/_lib/review-consent.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('16. the stage machine reads no follow-up outcome at all', !/ALL_GOOD|FOLLOW_UP_PROBLEM|NO_REPLY|sentiment|happy/i.test(src),
    (src.match(/ALL_GOOD|NO_REPLY|happy/gi) || []).slice(0, 3));
}

console.log('\n== 17-21. the thank-you: once, only for a review that exists ==');
{
  eq('17. an Operator\'s mark makes it due', thankYouStateFor({ reviewedMark: true }).state, 'DUE');
  eq('    a matched review makes it due', thankYouStateFor({ matchedReview: { review_event_id: 'r1', rating: 5 } }).state, 'DUE');
  eq('    a three-star-or-less review gets the real reply instead, never the cheerful template',
    thankYouStateFor({ matchedReview: { review_event_id: 'r1', rating: 3 } }).state, 'NONE');
  eq('    even if somebody also marked it reviewed', thankYouStateFor({ reviewedMark: true, matchedReview: { review_event_id: 'r1', rating: 2 } }).state, 'NONE');
  eq('18. once sent it is SENT, never due again', thankYouStateFor({ reviewedMark: true, thanked: true }).state, 'SENT');
  eq('19. nothing to thank when no review exists', thankYouStateFor({}).state, 'NONE');
  const { db } = world();
  await say(db, FOLLOW_UP_SENT);
  await say(db, REVIEW_ALREADY_REVIEWED, { channel: 'NONE', status: 'RECORDED' });
  const s = await stateOf(db);
  /* followup-seq-2: no thank-you text (Lyle thanks them in his Google reply); only the share ask a week on is left. */
  ok('20. marked reviewed: the request stops, no thank-you, no words; the share ask is next',
    s.review_state === STAGES.ALREADY_REVIEWED && s.step !== STEPS.THANK_YOU && !s.text_thank &&
    ((s.step === STEPS.REFERRAL_ASK) || (s.step === null && s.hold === 'SHARE_LATER')), [s.step, s.hold, s.text]);
  await say(db, 'REFERRAL_ASK_SENT');
  const done = await stateOf(db);
  eq('21. once asked to share, nothing more for this delivery', [done.step, done.hold], [null, 'ASKED_TO_SHARE']);
}

console.log('\n== 22-24. one link, one source ==');
{
  const fs = await import('node:fs');
  const ui = fs.readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('22. the Operator never spells the link', !/g\.page\/r\//.test(ui));
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]);
  const root = new URL('../../', import.meta.url).pathname;
  const spelled = [...walk(root + 'functions'), ...walk(root + 'operator'), ...walk(root + 'workers')]
    .filter((f) => /\.(m?js|html|css)$/.test(f)).filter((f) => /CfjM3MezTkQxEBM/.test(fs.readFileSync(f, 'utf8')));
  eq('23. exactly one server or Operator file spells it', spelled.map((f) => f.replace(root, '')), ['functions/_lib/review-request.mjs']);
  ok('24. the retired one-message ask and the permission/link texts are gone',
    !/reviewRequestFor|permissionText|linkText|reviewConsentFor/.test(fs.readFileSync(root + 'functions/_lib/review-request.mjs', 'utf8') +
      fs.readFileSync(root + 'functions/_lib/review-consent.mjs', 'utf8')));
}

console.log('\n== 25. a review link the driver already texted (S-12) ==');
{
  const ev = (payload, at = '2031-05-17T19:01:00.000Z') => ({ payload, at });
  eq('25a. ready + QR shown is not a sent link', reviewLinkRead([ev({ outcome: 'ASKED', detail: '' })]).sent, false);
  eq('25b. scanned or opened on the spot is not a sent link', reviewLinkRead([ev({ outcome: 'ASKED', detail: 'SCANNED' })]).sent, false);
  eq('25c. declined, not asked, already reviewed: not a sent link',
    [{ outcome: 'ASKED', detail: 'NO_COMMIT' }, { outcome: 'NOT ASKED' }, { outcome: 'ALREADY REVIEWED' }].map((p) => reviewLinkRead([ev(p)]).sent), [false, false, false]);
  eq('25d. did not have their phone (NEEDS_LINK) is a sent link, dated by the event', reviewLinkRead([ev({ outcome: 'ASKED', detail: 'NEEDS_LINK' })]),
    { sent: true, at: '2031-05-17T19:01:00.000Z' });
  eq('25e. the driver\u2019s own stamp wins for the date', reviewLinkRead([ev({ outcome: 'ASKED', detail: '', link_sent_at: '2031-05-17T21:00:00.000Z' })]),
    { sent: true, at: '2031-05-17T21:00:00.000Z' });
  eq('25f. link_sent: false un-sends it', reviewLinkRead([ev({ outcome: 'ASKED', detail: 'NEEDS_LINK' }), ev({ outcome: 'ASKED', detail: 'NEEDS_LINK', link_sent: false })]).sent, false);
  eq('25g. a later, different answer does not erase a link already texted',
    reviewLinkRead([ev({ outcome: 'ASKED', detail: 'NEEDS_LINK' }), ev({ outcome: 'ASKED', detail: 'SCANNED' })]).sent, true);
  eq('25h. no events, no link', reviewLinkRead([]), { sent: false, at: null });
  eq('25i. the words', [linkSentContext({ driverFirstName: 'Warrick', whenWords: 'on Saturday' }), linkSentContext({})],
    ['Review link already sent by Warrick on Saturday.', 'Review link already sent by the driver.']);
  const r = reviewStageFor({ linkSent: true, today: TODAY });
  eq('25j. the stage keeps the delivery on the list, with nothing to send', [r.stage, r.eligible, r.link_sent], [STAGES.LINK_ALREADY_SENT, true, true]);
  eq('25k. already reviewed outranks it; an open issue outranks it; a request already recorded outranks it',
    [reviewStageFor({ linkSent: true, reviewedMark: true, today: TODAY }).stage, reviewStageFor({ linkSent: true, issueOpen: true, today: TODAY }).stage,
     reviewStageFor({ linkSent: true, requestSent: true, today: TODAY }).stage],
    [STAGES.ALREADY_REVIEWED, STAGES.ISSUE_OPEN, STAGES.REQUEST_SENT]);
  eq('25l. NOT NOW holds it', reviewStageFor({ linkSent: true, notNowUntil: '2031-05-20', today: TODAY }).stage, STAGES.NOT_NOW);

  const { raw, db } = world();
  ins(raw, 'completion_events', { event_id: 'rv_1', route_stop_id: 'stp_1', event_type: 'REVIEW_STATUS',
    event_payload_json: JSON.stringify({ outcome: 'ASKED', detail: 'NEEDS_LINK' }), client_created_at: DAY + 'T18:30:00.000Z', server_received_at: DAY + 'T18:30:01.000Z' });
  await say(db, FOLLOW_UP_SENT, { bodyText: 'x', status: 'SENT' });
  const st = await stateOf(db);
  eq('25m. the delivery\u2019s review step: asked on the 19th, sent on the 17th', [st.step, st.link_already_sent, st.text, st.in_person_says],
    [STEPS.REVIEW_REQUEST, true, null, 'Review link already sent by Bowman on Saturday.']);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
