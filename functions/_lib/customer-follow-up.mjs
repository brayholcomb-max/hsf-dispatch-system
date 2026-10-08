/* THE DAY AFTER: DID THE WOOD ARRIVE ALRIGHT? (P5A, 2026-09-20)
 *
 * THE ASK. For every delivery that actually happened, the next day HSF should put a
 * copy-ready follow-up in front of whoever is running the business, so a customer hears from a
 * person rather than from nobody.
 *
 * WHAT THIS IS NOT. It is not the Google review ask. That one lives in `review-request.mjs`,
 * has its own eligibility rules, and is deliberately neutral about how somebody felt. This is
 * the plainer thing that comes first: a short message asking whether the delivery was alright.
 * Keeping them separate matters — a customer who had a problem should hear "is everything
 * okay?" and must not be handed a review link in the same breath.
 *
 * WHAT IT NEVER DOES. It does not send. HSF has never sent a customer message on its own and
 * this does not start. It prepares the words; Bray or Lyle send them from their own phone and
 * say so afterwards, and only that confirmation records FOLLOW_UP_SENT.
 *
 * WHY IT EXPIRES, AND WHY THAT IS NOT LAZINESS. P1's report was stale customer-message tasks
 * sitting in the list for ever. A follow-up about a delivery three weeks ago is not a task
 * anybody is going to do, and pretending otherwise is what makes a list stop being believed.
 * So the window is finite and explicit: past it, the obligation closes itself and says why.
 *
 * NO NEW TABLE, NO NEW COLUMN. The send and the outcome are both `communication_events` rows,
 * which is already the one place HSF records "this customer was told something". A problem
 * raises an ISSUE, which is already how HSF says "somebody needs to fix this" — rather than a
 * second, parallel idea of trouble that no other screen would know about.
 */
import { businessDayRange } from './business-date.mjs';
import { deliveredBy, deliveredByWords, BASIS } from './delivered-by.mjs';
import { senderPhrase, customerFacingSenderName } from './sender-identity.mjs';
import { salutationOrNull, properFirstName } from './customer-name.mjs';
import { readConsent, suppressionFor } from './contact-consent.mjs';

/* Sent by a person, confirmed by a person. */
export const FOLLOW_UP_SENT = 'FOLLOW_UP_SENT';

/* DELIBERATELY PASSED OVER, with a reason, by a person. This is not the same as never having
   done it: the queue stops asking, and the record says who decided and why. P5B added it so the
   12-deep historical backlog could be worked honestly instead of silently cleared. */
export const FOLLOW_UP_SKIPPED = 'FOLLOW_UP_SKIPPED';

/* WHAT CAME BACK. Three outcomes, because those are the three things that actually happen, and
   the difference between them changes what HSF does next. */
export const OUTCOMES = {
  ALL_GOOD: 'FOLLOW_UP_ALL_GOOD',     // they answered and it was fine
  PROBLEM: 'FOLLOW_UP_PROBLEM',       // they answered and something is wrong -> an ISSUE
  NO_REPLY: 'FOLLOW_UP_NO_REPLY'      // they never answered, which is normal and not a failure
};
const OUTCOME_TYPES = Object.values(OUTCOMES);

/* A follow-up is worth doing for about a fortnight. After that the moment has passed. */
export const WINDOW_DAYS = 14;

const dayNumber = (isoDate) => Math.floor(Date.parse(String(isoDate) + 'T00:00:00.000Z') / 86400000);
const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || null;

/* HOW LATE IS THIS ONE, in words Lyle can read at a glance.
 *
 * P5B. The card used to say "yesterday" whatever the date was. With a backlog that is simply
 * false, and it also hides the thing he most needs to know before he sends: how late he is. */
export function deliveredWords(daysAgo, deliveredDate) {
  const n = Number(daysAgo);
  if (!Number.isFinite(n)) return deliveredDate ? 'Delivered ' + deliveredDate : 'Delivered';
  if (n <= 0) return 'Delivered today';
  if (n === 1) return 'Delivered yesterday';
  if (n < 7) return 'Delivered ' + n + ' days ago' + (deliveredDate ? ' · ' + deliveredDate : '');
  return 'Delivered ' + deliveredDate + ' · ' + n + ' days ago';
}

/* THE WORDS.
 *
 * Short, because it is read on a phone and answered on a phone. It names the driver only when
 * the app actually saw that person deliver it — an ASSIGNED_ONLY guess put into a customer's
 * message is HSF telling somebody something it does not know. And it asks one question, so
 * there is one thing to answer. */
export function followUpText({ order, deliveredByName = null, senderName = null, actor = null,
                               daysAgo = 1 } = {}) {
  /* MR. + LAST NAME (owner rule 2026-09-25). No usable last name, no draft: the caller's card
     says CUSTOMER LAST NAME NEEDED instead of greeting somebody by a first name. */
  const who = salutationOrNull(order && order.customer_name, { title: order && order.title });
  if (!who) return null;
  const hi = 'Hi ' + who + ', ';

  /* TRUTHFUL ABOUT WHEN (P5B). The first version said "yesterday" for every follow-up, which is
     a lie the moment there is a backlog — and P5A's first production load had twelve of them,
     the oldest eight days old. A customer who reads "yesterday" about a delivery from last week
     learns that HSF's messages are automated and not read, which is the opposite of the point.
     Past the first couple of days the sentence stops claiming a day at all.

     It does NOT apologise for being late. An apology for a workflow the customer never knew
     about draws attention to a problem that was not theirs, and the owner's tone is plain. */
  const recent = Number(daysAgo) <= 2;
  const driver = deliveredByName ? firstName(deliveredByName) : null;

  /* Two shapes, because there are two situations. Yesterday's delivery is a moment somebody
     remembers, so the sentence names it. A delivery from last week is "your recent delivery",
     which is true whether it was five days ago or twelve, and does not make HSF sound like it
     has lost track of its own week. */
  /* A SENTENCE STARTS WITH A CAPITAL. With no confirmed driver this read
     "this is High School Firewood. we delivered your firewood yesterday" — the introduction ends
     the sentence, so what follows begins one. */
  /* THE FIRST MESSAGE IS A CHECK, AND NOTHING ELSE (CL1.1). It mentions no review, carries no
     link, and asks one open question a person can answer in three words. Whatever they say back
     is recorded as business truth; it is not a score, and it is not what decides whether HSF may
     ask them about a review later. */
  const opening = recent
    ? (driver ? driver + ' dropped your firewood off yesterday'
              : 'We delivered your firewood yesterday') +
      '. I wanted to check in and see how everything went.'
    : 'I wanted to check in about your recent firewood delivery' +
      (driver ? ' that ' + driver + ' dropped off' : '') +
      ' and see how everything went.';

  /* SIGNED AND INTRODUCED BY THE SAME PERSON (CL1). The opening hard-coded the company while the
     signature carried a name, so a check-in read "this is High School Firewood … — Bray". Both
     ends now come from `sender-identity.mjs`, which is the one place that knows what a customer
     may be told about who is writing. */
  /* SIGNED WITHOUT A DASH (CL1.1, owner rule). The sign-off carried an em dash, which the owner
     does not want anywhere in a customer draft, sign-off included. */
  /* Somebody signs it, always: the person if HSF knows who is writing, the company otherwise.
     A message that trails off unsigned reads like it came from a machine. */
  const signer = senderName || customerFacingSenderName(actor) || 'High School Firewood';
  return hi + senderPhrase(actor) + ' ' + opening + '\n\n' +
    'If anything is not right, tell me and we will come fix it.' +
    '\n\nThanks,\n' + signer;
}

/* WHY A PARTICULAR ORDER IS OR IS NOT WORTH FOLLOWING UP ON.
 *
 * Every test is about the delivery, the clock, or what HSF has already said. None of them is
 * about the customer. */
export async function followUpFor(db, order, { today, senderName = null, actor = null } = {}) {
  if (!order || !order.id) return null;
  const blockers = [];

  if (String(order.order_status || '').toUpperCase() !== 'COMPLETED') blockers.push('NOT_DELIVERED_YET');
  if (order.archived_at) blockers.push('ARCHIVED');

  /* EVERY FACT ABOUT THIS ORDER IS ASKED FOR AT ONCE (OCP1). These five reads do not depend on
     each other, and awaiting them one by one cost TODAY ~75 sequential D1 round trips on
     production's 13 candidate orders — ~3.4 s of a 7.8 s screen. Asked together they travel as
     one batch when the caller's binding coalesces (see d1-coalesce.mjs), and still in parallel
     when it does not. The rules below are unchanged. */
  const [attribution, sent, skipped, openRecovery, outcome] = await Promise.all([
    deliveredBy(db, order.id).catch(() => null),
    db.prepare(
      `SELECT id, occurred_at FROM communication_events
        WHERE order_id = ? AND type = ? AND status = 'SENT'
        ORDER BY occurred_at DESC LIMIT 1`).bind(order.id, FOLLOW_UP_SENT).first().catch(() => null),
    /* PASSED OVER ON PURPOSE. A skip is a decision somebody made and it is kept as one — the
       queue stops offering it, and the reason stays readable. It is not "done" and it is not
       "never happened". */
    db.prepare(
      `SELECT id, occurred_at, body_text FROM communication_events
        WHERE order_id = ? AND type = ? ORDER BY occurred_at DESC LIMIT 1`)
      .bind(order.id, FOLLOW_UP_SKIPPED).first().catch(() => null),
    /* Somebody is already fixing something for this customer. They do not also need to be
       asked whether everything was fine. */
    db.prepare(
      `SELECT id FROM service_recovery
        /* THE SPELLING IS THE BUG (found P5B, 2026-09-20). The schema's CHECK constraint writes
           CANCELLED with two Ls; this list had one, so a cancelled make-good matched none of
           these values and went on counting as OPEN — permanently blocking that customer's
           review ask and their follow-up, for an issue that had been called off. Both spellings
           are listed now: the schema's, and the one a future migration might use. */
        WHERE original_order_id = ?
          AND status NOT IN ('FULFILLED', 'CANCELLED', 'CANCELED', 'RESOLVED')
        LIMIT 1`).bind(order.id).first().catch(() => null),
    db.prepare(
      `SELECT type, occurred_at FROM communication_events
        WHERE order_id = ? AND type IN (${OUTCOME_TYPES.map(() => '?').join(',')})
        ORDER BY occurred_at DESC LIMIT 1`)
      .bind(order.id, ...OUTCOME_TYPES).first().catch(() => null)
  ]);
  const deliveredDate = (attribution && attribution.route_date) || order.planned_date || order.requested_date;

  /* NOT BEFORE THE DAY IS OVER. Texting somebody "how was yesterday" on the same afternoon the
     driver was in their driveway reads as a form letter, because it is one. */
  if (today && deliveredDate) {
    const age = dayNumber(today) - dayNumber(deliveredDate);
    if (age < 1) blockers.push('TOO_SOON');
    else if (age > WINDOW_DAYS) blockers.push('TOO_LATE');
  }
  if (sent) blockers.push('ALREADY_SENT');
  if (skipped) blockers.push('SKIPPED');
  if (openRecovery) blockers.push('OPEN_SERVICE_ISSUE');

  /* The driver's name goes in the message only when the app saw them deliver it. */
  const namedDriver = attribution && attribution.basis === BASIS.CONFIRMED
    ? attribution.driver_name : null;

  const daysAgo = (today && deliveredDate) ? dayNumber(today) - dayNumber(deliveredDate) : 1;

  return {
    order_id: order.id,
    eligible: blockers.length === 0,
    blockers,
    /* The one a screen shows, named the same way the review ask names its own (CL1). */
    blocker: blockers[0] || null,
    delivered_date: deliveredDate || null,
    days_ago: daysAgo,
    /* Said in words, because "3" on a card is not an answer to "how late am I?". */
    delivered_words: deliveredWords(daysAgo, deliveredDate),
    backlog: daysAgo > 2,
    delivered_by: attribution || null,
    /* The same three sentences the order sheet uses, so the queue and the order can never
       disagree about who delivered something. */
    delivered_by_words: attribution ? deliveredByWords(attribution) : null,
    text: followUpText({ order, deliveredByName: namedDriver, senderName, actor, daysAgo }),
    last_name_needed: !salutationOrNull(order.customer_name, { title: order.title }),
    sent_at: sent ? sent.occurred_at : null,
    skipped_at: skipped ? skipped.occurred_at : null,
    skipped_reason: skipped ? (skipped.body_text || null) : null,
    outcome: outcome ? outcome.type : null,
    outcome_at: outcome ? outcome.occurred_at : null,
    /* Said on the object, so the next person to read this code does not have to infer it. */
    policy: 'Prepared for every delivery the same way and never sent by HSF. It is not the ' +
      'review ask: a customer with a problem is asked about the problem, not for a review.'
  };
}

/* EVERY DELIVERY THAT IS OWED ONE, oldest first — because the oldest is the one closest to
   being too late to bother with. */
export async function followUpsDue(db, { today, limit = 50, senderName = null, actor = null } = {}) {
  if (!today) return [];
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.title, o.phone, o.order_status, o.archived_at,
            o.planned_date, o.requested_date
       FROM orders o
      WHERE o.order_status = 'COMPLETED'
        AND o.archived_at IS NULL
        AND COALESCE(o.planned_date, o.requested_date) <= ?
        AND COALESCE(o.planned_date, o.requested_date) >= ?
        AND NOT EXISTS (SELECT 1 FROM communication_events c
                         WHERE c.order_id = o.id AND c.type = ? AND c.status = 'SENT')
      ORDER BY COALESCE(o.planned_date, o.requested_date) ASC
      LIMIT ?`
  /* DELIBERATELY WIDER THAN THE RULE. This query only narrows the rows worth looking at; the
     dates on the ORDER and the date the wood actually went out are not always the same, and
     `followUpFor` decides from the route the delivery was recorded on. A prefilter that was
     exactly the rule would silently drop the cases where the two disagree. */
  ).bind(today, isoDaysBefore(today, WINDOW_DAYS + 3), FOLLOW_UP_SENT, limit).all().catch(() => ({ results: [] }));

  /* All candidates at once (OCP1): order is kept, only the waiting is shared. */
  const facts = await Promise.all(results.map((row) => followUpFor(db, row, { today, senderName, actor })));
  const out = [];
  results.forEach((row, i) => {
    const f = facts[i];
    /* The recorded title travels too (customer-messaging-1): without it this queue greeted a
       customer whose title was on file as if it were not. */
    if (f && f.eligible) out.push({ ...f, customer_name: row.customer_name, title: row.title || null, phone: row.phone });
  });
  return out;
}

/* THE QUEUE — ONE SURFACE, MANY RECORDS (P5B, 2026-09-20).
 *
 * P5A raised one obligation per delivery. On its first production load that was twelve cards,
 * and TODAY went from about 31 items to 43. Each card was legitimate and the screen was still
 * wrong: a list where routine courtesy outnumbers everything else stops being a list of what
 * needs doing. So TODAY now carries ONE card for the whole category, and this is what it
 * summarises. The individual follow-ups stay separate records underneath — nothing was merged
 * away, only the presentation changed.
 *
 * ORDERING, and it is the part that matters most:
 *
 *   1. A CUSTOMER WHO REPORTED A PROBLEM and is still owed something. They go first, always.
 *      Burying an unhappy customer under nine routine check-ins is the specific failure this
 *      ordering exists to prevent.
 *   2. THE NEWEST ROUTINE FOLLOW-UPS. Yesterday's delivery is the one where a check-in still
 *      feels like a person paying attention.
 *   3. THE OLDER BACKLOG, oldest last — still worth doing, least time-sensitive, and honest
 *      about its own age.
 *
 * `urgent` is not "older than N days". Age makes a follow-up LESS useful, not more urgent; the
 * only thing here that is genuinely urgent is somebody with an unresolved problem.
 */
export const BANDS = { ISSUE: 'OPEN_ISSUE', NEW: 'NEW', BACKLOG: 'BACKLOG' };

export async function followUpQueue(db, { today, limit = 100, senderName = null, actor = null } = {}) {
  const [allDue, awaiting, consent] = await Promise.all([
    followUpsDue(db, { today, limit, senderName, actor }),
    followUpsAwaitingReply(db, { today }),
    readConsent(db)
  ]);
  /* A CUSTOMER WHO SAID STOP IS NOT OWED A CHECK-IN (customer-messaging-1). A recorded STOP or wrong
     number takes them out of the count and the list (TODAY's card and the queue it opens agree); they
     are handed back as `suppressed` so the customer-message queue can show them under "Not sending". */
  const suppressedOf = (f) => suppressionFor(consent, f.phone, 'FOLLOW_UP');
  const due = allDue.filter((f) => !suppressedOf(f));
  const suppressed = allDue.filter((f) => suppressedOf(f)).map((f) => ({ ...f, suppressed_reason: suppressedOf(f) }));

  /* Which of these customers is HSF still in the middle of fixing something for? A follow-up is
     suppressed entirely while a service recovery is OPEN (that is `followUpFor`'s job), so what
     lands here is somebody whose issue has been RESOLVED and who is owed the check-in anyway —
     and they are still the most important person in the list. */
  const ids = due.map((f) => f.order_id);
  const hadIssue = new Set();
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const { results = [] } = await db.prepare(
      `SELECT DISTINCT original_order_id AS id FROM service_recovery
        WHERE original_order_id IN (${marks})`).bind(...ids).all().catch(() => ({ results: [] }));
    for (const r of results) hadIssue.add(r.id);
  }

  const band = (f) => hadIssue.has(f.order_id) ? BANDS.ISSUE
    : (f.backlog ? BANDS.BACKLOG : BANDS.NEW);
  const rank = { [BANDS.ISSUE]: 0, [BANDS.NEW]: 1, [BANDS.BACKLOG]: 2 };

  const items = due.map((f) => ({ ...f, band: band(f) })).sort((a, b) => {
    if (rank[a.band] !== rank[b.band]) return rank[a.band] - rank[b.band];
    /* Inside a band: newest first, so the message that still feels timely is the one on top. */
    return (a.days_ago || 0) - (b.days_ago || 0);
  });

  const oldest = items.length
    ? items.reduce((o, f) => (f.days_ago > o.days_ago ? f : o), items[0]) : null;

  return {
    count: items.length,
    items,
    suppressed,
    /* Sent, and waiting on an answer. Not part of `count`: these are not owed a message, they
       are owed a moment of Lyle's attention if the customer replied. */
    awaiting_reply: awaiting,
    awaiting_count: awaiting.length,
    /* What the one card says without opening it. */
    oldest_date: oldest ? oldest.delivered_date : null,
    oldest_days_ago: oldest ? oldest.days_ago : null,
    backlog_count: items.filter((f) => f.band === BANDS.BACKLOG).length,
    new_count: items.filter((f) => f.band === BANDS.NEW).length,
    issue_count: items.filter((f) => f.band === BANDS.ISSUE).length
  };
}

/* SENT, AND NOBODY HAS SAID WHAT CAME BACK (P5B).
 *
 * The other half of the job, and the half that would otherwise send Lyle hunting through orders.
 * A follow-up that has gone out leaves the due list immediately — correct, because it does not
 * need sending again — but the question "what did they say?" arrives a few hours later and had
 * nowhere to live. These are the ones waiting on that answer.
 *
 * It expires on its own. A check-in sent a fortnight ago whose reply nobody recorded is not a
 * task; it is silence, and silence is a legitimate outcome that needs no button pressed.
 */
export async function followUpsAwaitingReply(db, { today, days = 7 } = {}) {
  if (!today) return [];
  /* From the start of that GEORGIA day, not UTC midnight (8 PM EDT the evening before; ops-integrity-1). */
  const since = (businessDayRange(isoDaysBefore(today, days)) || {}).startIso || (isoDaysBefore(today, days) + 'T00:00:00.000Z');
  const { results = [] } = await db.prepare(
    `SELECT c.order_id, c.occurred_at, o.customer_name, o.phone
       FROM communication_events c
       JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.status = 'SENT' AND c.occurred_at >= ?
        AND o.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM communication_events x
                         WHERE x.order_id = c.order_id
                           AND x.type IN (${OUTCOME_TYPES.map(() => '?').join(',')}))
      GROUP BY c.order_id
      ORDER BY c.occurred_at DESC`
  ).bind(FOLLOW_UP_SENT, since, ...OUTCOME_TYPES).all().catch(() => ({ results: [] }));
  return results.map((r) => ({
    order_id: r.order_id, customer_name: r.customer_name, phone: r.phone,
    sent_at: r.occurred_at
  }));
}

/* THE ONE CARD'S WORDS. Deliberately a count and a date, because that is the whole decision:
   how many people are waiting, and how late the worst one is. */
export function queueTitle(count) {
  if (!count) return 'No customer follow-ups waiting';
  return count === 1 ? '1 customer follow-up waiting'
                     : count + ' customer follow-ups waiting';
}

export function queueDetail(q) {
  if (!q || !q.count) return 'Nobody is owed a check-in.';
  const bits = [];
  if (q.issue_count) {
    bits.push(q.issue_count === 1
      ? '1 had a problem HSF fixed — they come first'
      : q.issue_count + ' had problems HSF fixed — they come first');
  }
  if (q.new_count) bits.push(q.new_count + ' from the last couple of days');
  if (q.backlog_count) {
    bits.push(q.backlog_count + ' older, back to ' + (q.oldest_date || 'earlier'));
  }
  return bits.join(' · ') + '. HSF does not send these — you do.';
}

/* FOLLOW-UPS THAT NO LONGER NEED DOING.
 *
 * The exact complement of `followUpsDue`, and it has to be exact. An obligation that is raised
 * by one rule and closed by a DIFFERENT, narrower rule is how a task ends up stuck in the list
 * for ever: it stops being raised, and nothing ever closes the one already there.
 *
 * So this asks the obligation table itself which follow-ups are open, and closes every one that
 * is not in today's due list — whether it was sent, went past the window, was archived, or a
 * service issue took it over. Whatever reason a follow-up stops being due, it also stops being
 * asked for. This is the other half of P1's report: raising tasks is easy, and a list nobody
 * trusts is what you get when nothing ever closes.
 */
export async function followUpsSettled(db, { today, dueOrderIds = [] } = {}) {
  const due = new Set(dueOrderIds);
  const { results = [] } = await db.prepare(
    `SELECT entity_id FROM operator_obligations
      WHERE type = 'CUSTOMER_FOLLOW_UP' AND completed_at IS NULL`
  ).all().catch(() => ({ results: [] }));
  return results.map((r) => r.entity_id).filter((id) => id && !due.has(id));
}

export function isoDaysBefore(isoDate, days) {
  const d = new Date(String(isoDate) + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/* The words on the card. The customer's name is the point — "follow up with Jeffrey" is a
   thing a person can do; "CUSTOMER_FOLLOW_UP" is not. */
export function followUpTitle(customerName) {
  const who = properFirstName(customerName);
  return who ? 'Check in with ' + who + ' about yesterday' : 'Check in about yesterday’s delivery';
}

export function outcomeWords(type) {
  if (type === OUTCOMES.ALL_GOOD) return 'They said it was fine.';
  if (type === OUTCOMES.PROBLEM) return 'They reported a problem.';
  if (type === OUTCOMES.NO_REPLY) return 'No reply — which is normal.';
  return null;
}
