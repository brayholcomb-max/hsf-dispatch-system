/* CL1.1 — ASK FIRST, SEND THE LINK SECOND (2026-09-23).
 *
 * The owner read the shipped review message and said what it was: a form letter that asked for a
 * review "good or bad" and pasted a Google link at somebody who had not agreed to receive one.
 * The conversation is three steps now, and this proves each one only opens when the one before
 * it was answered.
 *
 * AND IT PROVES THE THING THAT MATTERS MOST: what opens the permission step is the state of the
 * WORK, never what the customer said. A customer who never replied, and one whose problem was
 * settled, reach it exactly as a delighted one does. Anything else is review gating. */
import { freshDb, ins } from './_memory-db.mjs';
import { reviewConsentFor, permissionText, linkText, STAGES,
  PERMISSION_ASK_SENT, PERMISSION_YES, PERMISSION_NO, LINK_SENT, LEGACY_ASK_SENT,
  CHECK_IN_GRACE_DAYS, NO_ANSWER_DAYS }
  from '../../functions/_lib/review-consent.mjs';
import { REVIEW_LINK } from '../../functions/_lib/review-request.mjs';
import { recordCommunication } from '../../functions/_lib/comms.mjs';
import { followUpText, OUTCOMES } from '../../functions/_lib/customer-follow-up.mjs';
import { resolveRecovery, RESOLUTIONS } from '../../functions/_lib/service-recovery-close.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const DAY = '2031-05-17', TS = '2031-05-17T20:00:00.000Z';
function world({ status = 'COMPLETED' } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Bowman Hart', phone: '(555) 010-0001', active: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'routes', { id: 'rte_1', route_date: DAY, driver_id: 'drv_1', status: 'APPROVED',
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Dana Fields', canonical_key: 'ord_1',
    phone: '(555) 020-3000', amount_due_cents: 29500, order_status: status, planned_date: DAY,
    requested_date: DAY, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_1', route_id: 'rte_1', order_id: 'ord_1', stop_sequence: 0,
    status: 'COMPLETE', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  return { raw, db };
}
const order = async (db) => db.prepare(`SELECT * FROM orders WHERE id = 'ord_1'`).first();
const say = (db, type, occurredAt = null) =>
  recordCommunication(db, { orderId: 'ord_1', type, channel: 'SMS', actorId: 'BRAY', occurredAt });
/* OS1: the check-in comes first. A finished one (any answer) is what these older cases assume. */
const checkedIn = async (db, outcome = OUTCOMES.ALL_GOOD) => { await say(db, 'FOLLOW_UP_SENT'); await say(db, outcome); };

console.log('\n== 1-3. the first message is a check on the delivery, and nothing else ==');
{
  const t = followUpText({ order: { customer_name: 'Dana Fields' }, deliveredByName: 'Bowman Hart', actor: 'OPERATOR' });
  ok('1. the experience check asks how it went', /how everything went/i.test(t), t.slice(0, 120));
  ok('2. it mentions no review and carries no link', !/review|google|g\.page/i.test(t), t);
  ok('3. and no em dash anywhere in it, sign-off included', !/—/.test(t), t.slice(-60));
}

console.log('\n== 4-8. what opens the permission step is the work, never the words ==');
{
  const { raw, db } = world();
  /* A customer who said nothing at all. */
  await say(db, 'FOLLOW_UP_SENT');
  await say(db, OUTCOMES.NO_REPLY);
  const v = await reviewConsentFor(db, await order(db), { actor: 'OPERATOR' });
  eq('7-8. a customer who never replied reaches the permission step', v.stage, STAGES.ASK_PERMISSION);

  /* A customer who reported a problem: the ask waits on the work, not on the mood. */
  const { raw: raw2, db: db2 } = world();
  ins(raw2, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_1', original_date: DAY,
    reason: 'Stacking was not finished.', status: 'OPEN', pricing_treatment: 'UNRESOLVED',
    data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: TS, updated_at: TS });
  await checkedIn(db2, OUTCOMES.PROBLEM);
  const blocked = await reviewConsentFor(db2, await order(db2));
  eq('5. while HSF owes them something, nobody asks about a review', blocked.stage, STAGES.ISSUE_OPEN);
  ok('   and the screen says why in five words', /fix what they are owed/i.test(blocked.says), blocked.says);

  await resolveRecovery(db2, { id: 'rec_1', resolution: RESOLUTIONS.RESOLVED_WITH_CUSTOMER, actor: 'BRAY', now: TS });
  const after = await reviewConsentFor(db2, await order(db2));
  eq('6. once it is settled the same neutral step opens', after.stage, STAGES.ASK_PERMISSION);

  /* And the eligibility never reads an outcome. */
  const src = (await import('node:fs')).readFileSync(
    new URL('../../functions/_lib/review-consent.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  ok('8. the stage machine reads no follow-up outcome at all',
    !/ALL_GOOD|FOLLOW_UP_PROBLEM|NO_REPLY|sentiment|happy/i.test(src),
    (src.match(/ALL_GOOD|NO_REPLY|happy/gi) || []).slice(0, 3));
}

console.log('\n== 9-11. the question, and what it must not contain ==');
{
  const q = permissionText({ order: { customer_name: 'Dana Fields' }, actor: 'OPERATOR' });
  ok('9. the permission message carries no link', !/g\.page|http/i.test(q), q);
  ok('10. it asks for no rating', !/star|rating|5|five/i.test(q), q);
  ok('11. it asks nobody to name a driver', !/driver|mention/i.test(q), q);
  ok('   it asks the question plainly', /willing to leave us an honest Google review/.test(q), q);
  ok('   it does not describe the review it wants', !/good or bad|positive|great review/i.test(q), q);
  ok('   no em dash', !/—/.test(q), q);
  ok('   and it is introduced by the person sending it', /this is Lyle with High School Firewood/.test(q), q.slice(0, 70));
}

console.log('\n== 12-16. yes, no, silence, and the link ==');
{
  const { db } = world();
  await checkedIn(db);
  let v = await reviewConsentFor(db, await order(db), { actor: 'OPERATOR' });
  eq('the funnel starts at the question', v.stage, STAGES.ASK_PERMISSION);
  /* AND THE TEXT THAT STAGE SERVES IS THE QUESTION. Asserting the stage alone would pass even
     if the link were handed out at the first step, which is the whole thing this pass exists to
     stop. */
  ok('   and the words it hands over contain no link',
    !!v.text && !/g\.page|http/i.test(v.text), (v.text || '').slice(0, 120));
  ok('   they are the question, not a thank-you for a review nobody agreed to',
    /Would you be willing/.test(v.text || ''), (v.text || '').slice(0, 120));
  await say(db, PERMISSION_ASK_SENT);
  v = await reviewConsentFor(db, await order(db));
  eq('14. asked, and nobody has answered: the link is not offered', [v.stage, !!v.text],
    [STAGES.WAITING_ON_ANSWER, false]);

  await say(db, PERMISSION_YES);
  v = await reviewConsentFor(db, await order(db), { actor: 'OPERATOR' });
  eq('12. a yes unlocks the link, and only then', v.stage, STAGES.SEND_LINK);
  ok('   the link message carries the one canonical link', v.text.indexOf(REVIEW_LINK) !== -1, v.text.slice(0, 80));
  ok('   and no em dash', !/—/.test(v.text), v.text);
  await say(db, LINK_SENT);
  v = await reviewConsentFor(db, await order(db));
  eq('15-16. once sent it is finished, and a refresh does not offer it again',
    [v.stage, !!v.text], [STAGES.LINK_SENT, false]);

  const { db: db2 } = world();
  await checkedIn(db2);
  await say(db2, PERMISSION_ASK_SENT);
  await say(db2, PERMISSION_NO);
  const no = await reviewConsentFor(db2, await order(db2));
  eq('13. a no is final for this delivery, and quiet about it', [no.stage, !!no.text],
    [STAGES.DECLINED, false]);
}

console.log('\n== OS1: the check-in comes first, and it is still never read for sentiment ==');
{
  const NOW = Date.parse('2031-05-25T15:00:00.000Z');
  const ago = (days) => new Date(NOW - days * 86400000).toISOString();
  const { db } = world();
  eq('a delivered customer nobody has checked in with is not asked about a review yet',
     (await reviewConsentFor(db, await order(db), { now: NOW })).stage, STAGES.WAITING_ON_CHECK_IN);
  ok('  and there is no text to send', !(await reviewConsentFor(db, await order(db), { now: NOW })).text);
  await say(db, 'FOLLOW_UP_SENT', ago(1));
  eq('the check-in went out yesterday: still waiting for it',
     (await reviewConsentFor(db, await order(db), { now: NOW })).stage, STAGES.WAITING_ON_CHECK_IN);
  const { db: dbQuiet } = world();
  await recordCommunication(dbQuiet, { orderId: 'ord_1', type: 'FOLLOW_UP_SENT', channel: 'SMS', actorId: 'BRAY',
    occurredAt: ago(CHECK_IN_GRACE_DAYS) });
  eq(CHECK_IN_GRACE_DAYS + ' days of silence after the check-in is an answer: the question opens',
     (await reviewConsentFor(dbQuiet, await order(dbQuiet), { now: NOW })).stage, STAGES.ASK_PERMISSION);
  for (const outcome of [OUTCOMES.ALL_GOOD, OUTCOMES.NO_REPLY]) {
    const { db: d } = world();
    await say(d, 'FOLLOW_UP_SENT', ago(0.5));
    await say(d, outcome, ago(0.2));
    eq('  any recorded answer opens it the same way (' + outcome.replace('FOLLOW_UP_', '') + ')',
       (await reviewConsentFor(d, await order(d), { now: NOW })).stage, STAGES.ASK_PERMISSION);
  }
  const { db: dbSkip } = world();
  await recordCommunication(dbSkip, { orderId: 'ord_1', type: 'FOLLOW_UP_SKIPPED', channel: 'NONE',
    status: 'SKIPPED', bodyText: 'Test fixture: they called us first.', actorId: 'BRAY' });
  eq('a check-in skipped on purpose, with a reason, opens it too',
     (await reviewConsentFor(dbSkip, await order(dbSkip), { now: NOW })).stage, STAGES.ASK_PERMISSION);
}

console.log('\n== OS1: a question nobody answers ends ==');
{
  const NOW = Date.parse('2031-06-20T15:00:00.000Z');
  const { db } = world();
  await checkedIn(db);
  await recordCommunication(db, { orderId: 'ord_1', type: PERMISSION_ASK_SENT, channel: 'SMS', actorId: 'BRAY',
    occurredAt: new Date(NOW - (NO_ANSWER_DAYS - 1) * 86400000).toISOString() });
  eq('asked ' + (NO_ANSWER_DAYS - 1) + ' days ago: still waiting', (await reviewConsentFor(db, await order(db), { now: NOW })).stage,
     STAGES.WAITING_ON_ANSWER);
  const later = await reviewConsentFor(db, await order(db), { now: NOW + 86400000 });
  eq('asked ' + NO_ANSWER_DAYS + ' days ago and never answered: NO_ANSWER, finished', later.stage, STAGES.NO_ANSWER);
  ok('  with nothing to send and nothing to answer', !later.text && !later.answerable, later);
  await say(db, PERMISSION_YES);
  eq('a late yes still counts (they answered after all)',
     (await reviewConsentFor(db, await order(db), { now: NOW + 86400000 })).stage, STAGES.SEND_LINK);
}

console.log('\n== 17. the customers production already asked the old way ==');
{
  const { db } = world();
  await say(db, LEGACY_ASK_SENT);
  const v = await reviewConsentFor(db, await order(db));
  eq('a customer asked before this pass is finished, not restarted', v.stage, STAGES.ASKED_THE_OLD_WAY);
  ok('  and the screen says what happened', /already asked/i.test(v.says), v.says);
}

console.log('\n== 18-20. the stage a screen resumes at, and the one link ==');
{
  const { db } = world({ status: 'NEW' });
  eq('18a. an undelivered order has no review step', (await reviewConsentFor(db, await order(db))).stage, STAGES.NOT_DELIVERED);
  const { raw: raw2, db: db2 } = world();
  ins(raw2, 'review_events', { id: 'rev_1', source: 'GOOGLE', rating: 5, imported_at: TS });
  ins(raw2, 'review_matches', { id: 'mat_1', review_event_id: 'rev_1', order_id: 'ord_1',
    driver_id: 'drv_1', status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
  eq('18b. somebody who already left one is not asked', (await reviewConsentFor(db2, await order(db2))).stage,
    STAGES.ALREADY_REVIEWED);

  const fs = await import('node:fs');
  const consent = fs.readFileSync(new URL('../../functions/_lib/review-consent.mjs', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('20. the review link is one constant, imported, never retyped into a screen',
    !/g\.page\/r\//.test(ui) && /import \{ REVIEW_LINK \}/.test(consent),
    (ui.match(/g\.page[^'"]*/g) || []).slice(0, 2));
  ok('19. no em dash in any customer draft this pass touched',
    !/—/.test(permissionText({ order: { customer_name: 'D F' } })) &&
    !/—/.test(linkText({ order: { customer_name: 'D F' } })) &&
    !/—/.test(followUpText({ order: { customer_name: 'D F' }, actor: 'BRAY' })));
}

console.log('\n== the policy lecture is not on Lyle’s screen ==');
{
  const ui = (await import('node:fs')).readFileSync(
    new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('the review sheet does not lecture him about Google policy',
    !/never asks for a rating, never asks anybody to mention a driver/.test(ui));
  ok('  and the sheet says what the next action is instead',
    /The link goes out after they say yes/.test(ui));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
