/* ASKING BEFORE SENDING (CL1.1, 2026-09-23).
 *
 * The first version put the Google link in the first message: one text that thanked the customer,
 * asked for an honest review "good or bad", and pasted a link. The owner read it on the screen and
 * said what it actually is — a form letter. A person asks first, and sends the link to somebody
 * who said yes.
 *
 * So there are three messages, in order, and each one is only offered when the one before it has
 * been answered:
 *
 *   1  EXPERIENCE CHECK      "How did everything go?"  It mentions no review and carries no link.
 *                            It is a check on the delivery, and nothing more. (customer-follow-up)
 *   2  PERMISSION            "Would you be willing to leave us an honest Google review?
 *                            I have a link I can send over."  STILL NO LINK.
 *   3  THE LINK              Sent only after the customer has said yes.
 *
 * WHAT DECIDES ELIGIBILITY, AND WHAT MUST NEVER DECIDE IT.
 *
 * The permission step opens when there is no unresolved service issue for that delivery. That is
 * a state of the WORK: HSF fixes what it owes somebody before asking them for anything. A
 * customer who had a problem that has since been settled is exactly as eligible as one who never
 * had a problem at all.
 *
 * It must never open because of what the customer SAID. Asking the pleased ones and skipping the
 * rest is review gating: it is against Google's policy, and the rating it produces describes
 * HSF's filtering rather than HSF's work. The outcome of the experience check is recorded for
 * the business, and it is not read here. The test suite proves that by walking a customer who
 * replied NO_REPLY and one who reported a problem that was then resolved.
 *
 * NOTHING IS SENT BY HSF. Each step prepares words a person copies and sends, and each step is
 * recorded only when that person says it went out. */
import { salutationOrNull, customerGreeting, LAST_NAME_NEEDED_WORDS } from './customer-name.mjs';
import { customerFacingSenderName } from './sender-identity.mjs';
import { REVIEW_LINK } from './review-request.mjs';
import { FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, OUTCOMES } from './customer-follow-up.mjs';

/* THE SEQUENCE IS ENFORCED, AND IT STILL READS NO SENTIMENT (OS1, plan E R6).
 *
 * The owner's order is check-in first, then the review question. `reviewConsentFor` used to offer
 * the question on any completed order with no open recovery, so it could go out before anybody
 * had asked how the delivery went. Now the question waits for the check-in to be FINISHED, and
 * finished means any of these, whatever the customer said:
 *
 *   an answer was recorded (any of the three outcomes; a problem opens a recovery, which pauses
 *     the question separately until it is settled)
 *   the check-in went out CHECK_IN_GRACE_DAYS ago and nobody recorded an answer (silence is an
 *     answer)
 *   a person deliberately skipped the check-in, with a reason
 *
 * WHICH answer it was is never read here: every outcome type opens it the same way. That is
 * option (b) of decision D1; "ask only the positive ones" is review gating and is NOT built.
 *
 * AND THE CONVERSATION ENDS. A question nobody answered in NO_ANSWER_DAYS is finished (NO_ANSWER,
 * terminal): nobody is asked twice and the screen stops offering "what did they say?". */
export const CHECK_IN_GRACE_DAYS = 3;
export const NO_ANSWER_DAYS = 14;
const CHECK_IN_ANSWERS = Object.values(OUTCOMES);
const DAY_MS = 86400000;

/* The whole vocabulary, as communication_events types. No new table: this is the same record of
   what passed between HSF and a customer that every other message uses. */
export const PERMISSION_ASK_SENT = 'REVIEW_PERMISSION_ASK_SENT';
export const PERMISSION_YES = 'REVIEW_PERMISSION_YES';
export const PERMISSION_NO = 'REVIEW_PERMISSION_NO';
export const LINK_SENT = 'REVIEW_LINK_SENT';
/* THE OLD EVENT, AND WHAT IT MEANT. Before this pass one message did the whole job: it asked and
   carried the link. A customer with this row has already been asked and already has the link, so
   they are finished, not at the start of the new funnel. Nothing rewrites those rows. */
export const LEGACY_ASK_SENT = 'REVIEW_REQUEST_SENT';

export const STAGES = {
  NOT_DELIVERED: 'NOT_DELIVERED',
  ISSUE_OPEN: 'ISSUE_OPEN',
  ALREADY_REVIEWED: 'ALREADY_REVIEWED',
  ASK_PERMISSION: 'ASK_PERMISSION',
  WAITING_ON_ANSWER: 'WAITING_ON_ANSWER',
  SEND_LINK: 'SEND_LINK',
  LINK_SENT: 'LINK_SENT',
  DECLINED: 'DECLINED',
  ASKED_THE_OLD_WAY: 'ASKED_THE_OLD_WAY',
  /* OS1: the check-in comes first. Not terminal. */
  WAITING_ON_CHECK_IN: 'WAITING_ON_CHECK_IN',
  /* OS1: asked, and nothing came back in two weeks. Terminal. */
  NO_ANSWER: 'NO_ANSWER'
};

/* What a screen says for each stage. Short: Lyle needs the next action, not a policy lecture. */
export const STAGE_WORDS = {
  NOT_DELIVERED: 'Not delivered yet.',
  ISSUE_OPEN: 'Fix what they are owed first.',
  ALREADY_REVIEWED: 'They have already left a review.',
  ASK_PERMISSION: 'Ask if they are willing.',
  WAITING_ON_ANSWER: 'Asked. Waiting to hear back.',
  SEND_LINK: 'They said yes. Send the link.',
  LINK_SENT: 'Link sent.',
  DECLINED: 'They said no.',
  ASKED_THE_OLD_WAY: 'Already asked, with the link.',
  WAITING_ON_CHECK_IN: 'Check in first. The review question comes after.',
  NO_ANSWER: 'Asked, and no answer came back. Finished.'
};

/* ADDRESSING SOMEBODY: MR. + LAST NAME (owner rule 2026-09-25). This used to take a stored
   title with the surname and otherwise fall back to the first name; the owner has since ruled
   that every customer text uses Mr. + last name, keeping a title somebody recorded. The decision
   is customer-name.mjs's, not this file's. Null means a last name is needed and no text is drafted. */
export function greetingFor(order) {
  return salutationOrNull(order && order.customer_name, { title: order && order.title });
}

/* STEP 2. The question. It carries no link, asks for no rating, names no driver, and does not
   describe the review it would like to receive. "Honest" is the only adjective, and it is the
   one Google's own guidance uses. */
export function permissionText({ order, actor = null } = {}) {
  const who = greetingFor(order);
  if (!who) return null;
  const sender = customerFacingSenderName(actor);
  const hello = customerGreeting(order && order.customer_name, { title: order && order.title }) + ', ';
  const intro = sender ? 'this is ' + sender + ' with High School Firewood. '
    : 'this is High School Firewood. ';
  return hello + intro +
    'Thank you for the feedback. Would you be willing to leave us an honest Google review? ' +
    'I have a link I can send over.';
}

/* STEP 3. Sent only to somebody who said yes, so it says thank you and gets out of the way. */
export function linkText({ order, actor = null } = {}) {
  const sender = customerFacingSenderName(actor);
  const who = greetingFor(order);
  if (!who) return null;
  return 'Thank you, ' + who + '. ' +
    'Here is the link to leave a Google review:\n\n' + REVIEW_LINK +
    (sender ? '\n\nThanks,\n' + sender : '');
}

/* WHERE THIS CUSTOMER IS IN THE CONVERSATION.
 *
 * One read of their message history, one of the service issue, one of whether a review is already
 * known. The answer is a stage and the one message that belongs to it. */
export async function reviewConsentFor(db, order, { actor = null, now = Date.now() } = {}) {
  if (!order) return { stage: STAGES.NOT_DELIVERED, says: STAGE_WORDS.NOT_DELIVERED };
  const delivered = String(order.order_status || '').toUpperCase() === 'COMPLETED' && !order.archived_at;
  if (!delivered) return { stage: STAGES.NOT_DELIVERED, says: STAGE_WORDS.NOT_DELIVERED, order_id: order.id };

  const [{ results: events = [] }, issue, reviewed, { results: checkIn = [] }] = await Promise.all([
    db.prepare(
      `SELECT type, occurred_at FROM communication_events
        WHERE order_id = ? AND status = 'SENT'
          AND type IN (?, ?, ?, ?, ?)
        ORDER BY occurred_at ASC`
    ).bind(order.id, PERMISSION_ASK_SENT, PERMISSION_YES, PERMISSION_NO, LINK_SENT, LEGACY_ASK_SENT)
      .all().catch(() => ({ results: [] })),
    db.prepare(
      `SELECT id FROM service_recovery
        WHERE original_order_id = ?
          AND status NOT IN ('FULFILLED','CANCELLED','CANCELED','RESOLVED') LIMIT 1`
    ).bind(order.id).first().catch(() => null),
    db.prepare(
      `SELECT m.id FROM review_matches m WHERE m.order_id = ? AND m.status IN ('MATCHED','CONFIRMED') LIMIT 1`
    ).bind(order.id).first().catch(() => null),
    /* Where the check-in stands: sent, skipped, or answered (any answer, never which). A skip is
       recorded with status SKIPPED, so status is not filtered here. */
    db.prepare(
      `SELECT type, occurred_at FROM communication_events
        WHERE order_id = ? AND type IN (${[FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, ...CHECK_IN_ANSWERS].map(() => '?').join(',')})
        ORDER BY occurred_at ASC`
    ).bind(order.id, FOLLOW_UP_SENT, FOLLOW_UP_SKIPPED, ...CHECK_IN_ANSWERS)
      .all().catch(() => ({ results: [] }))
  ]);

  const has = (t) => events.some((e) => e.type === t);
  const at = (t) => (events.find((e) => e.type === t) || {}).occurred_at || null;
  const base = { order_id: order.id, history: events.map((e) => ({ type: e.type, at: e.occurred_at })) };

  /* Terminal states first: they are true whatever else happened. */
  if (has(LINK_SENT)) {
    return { ...base, stage: STAGES.LINK_SENT, says: STAGE_WORDS.LINK_SENT, at: at(LINK_SENT) };
  }
  if (has(PERMISSION_NO)) {
    return { ...base, stage: STAGES.DECLINED, says: STAGE_WORDS.DECLINED, at: at(PERMISSION_NO) };
  }
  if (has(LEGACY_ASK_SENT) && !has(PERMISSION_ASK_SENT)) {
    return { ...base, stage: STAGES.ASKED_THE_OLD_WAY, says: STAGE_WORDS.ASKED_THE_OLD_WAY,
      at: at(LEGACY_ASK_SENT) };
  }
  if (reviewed) {
    return { ...base, stage: STAGES.ALREADY_REVIEWED, says: STAGE_WORDS.ALREADY_REVIEWED };
  }
  /* THE ONLY THING THAT PAUSES THE ASK: something HSF still owes them. Never what they said. */
  if (issue) {
    return { ...base, stage: STAGES.ISSUE_OPEN, says: STAGE_WORDS.ISSUE_OPEN, service_recovery_id: issue.id };
  }
  if (has(PERMISSION_YES)) {
    return { ...base, stage: STAGES.SEND_LINK, says: STAGE_WORDS.SEND_LINK,
      next_type: LINK_SENT, text: linkText({ order, actor }), ...lastNameFlag(order) };
  }
  if (has(PERMISSION_ASK_SENT)) {
    const askedAt = at(PERMISSION_ASK_SENT);
    const askedMs = Date.parse(askedAt || '');
    if (Number.isFinite(askedMs) && Number(now) - askedMs >= NO_ANSWER_DAYS * DAY_MS) {
      return { ...base, stage: STAGES.NO_ANSWER, says: STAGE_WORDS.NO_ANSWER, asked_at: askedAt };
    }
    return { ...base, stage: STAGES.WAITING_ON_ANSWER, says: STAGE_WORDS.WAITING_ON_ANSWER,
      asked_at: askedAt, answerable: true };
  }
  /* THE CHECK-IN COMES FIRST (see CHECK_IN_GRACE_DAYS above). */
  const checkInDone = (() => {
    if (checkIn.some((e) => e.type === FOLLOW_UP_SKIPPED || CHECK_IN_ANSWERS.includes(e.type))) return true;
    const sent = checkIn.find((e) => e.type === FOLLOW_UP_SENT);
    const sentMs = sent ? Date.parse(sent.occurred_at || '') : NaN;
    return Number.isFinite(sentMs) && Number(now) - sentMs >= CHECK_IN_GRACE_DAYS * DAY_MS;
  })();
  if (!checkInDone) {
    return { ...base, stage: STAGES.WAITING_ON_CHECK_IN, says: STAGE_WORDS.WAITING_ON_CHECK_IN };
  }
  return { ...base, stage: STAGES.ASK_PERMISSION, says: STAGE_WORDS.ASK_PERMISSION,
    next_type: PERMISSION_ASK_SENT, text: permissionText({ order, actor }), ...lastNameFlag(order) };
}

/* A step with words to send but no name to address them to says so, instead of going quiet. */
function lastNameFlag(order) {
  return greetingFor(order) ? {} : { last_name_needed: true, blocked_reason: LAST_NAME_NEEDED_WORDS };
}

/* Is there a message for a person to send right now? */
export const hasSomethingToSend = (view) =>
  !!(view && view.text && (view.stage === STAGES.ASK_PERMISSION || view.stage === STAGES.SEND_LINK));
