/* IS THIS PHONE STILL ANSWERING ITS ALERTS? (order-notify-1, Lyle through Bray, Mon 11/23 ~5:50 PM)
 *
 * Bray: "The operator says he's not getting notified by new orders that come in. That needs to be handled."
 *
 * What production showed. Every new order since Thu 11/19 was pushed to Lyle's one subscription and Apple ACCEPTED
 * every one (notification_sends attempted 1 / delivered 1, no error, the subscription active, last used minutes ago).
 * But Lyle's phone had not asked HSF what any of them was about since Thu 11/20 4:16 PM ET. Bray's phone had gone
 * quiet the day before. Accepted is not shown (push-test.js has always said so): a phone whose home-screen app lost
 * its permission, its service worker or its subscription on the phone's side keeps an endpoint Apple still takes.
 * Nothing in HSF noticed, so for three days every screen said "Alerts on" and every ledger said "delivered".
 *
 * THE EVIDENCE WAS ALREADY THERE. A push is bodiless; on receipt the service worker POSTs /api/push/latest with its
 * endpoint and HSF hands that push's alert out once, recording the claim under operator_settings
 * `push_claims:<subscription id>` (operator-events.mjs latestPushFor). That row's updated_at is the last moment this
 * phone ANSWERED a push. So, with no migration: a phone that has had alerts pushed to it after its last answer, the
 * oldest of them more than ANSWER_GRACE_MINUTES ago, is a phone that is not showing them.
 *
 * WHAT IT NEVER DOES. It never sends, never writes, never deactivates a subscription (Apple still takes the pushes;
 * only the phone can repair itself, by re-subscribing). It names no customer: counts and timestamps only. */

import { readRules, recipientsFor, lyleHears } from './notify-rules.mjs';

/* A push lives an hour at Apple (web-push.mjs TTL 3600): a phone off or out of signal for that long can miss one
   honestly. Ninety minutes past the oldest unanswered push, and at least two of them, is a phone that is not
   answering, not a phone that was in a basement. */
export const ANSWER_GRACE_MINUTES = 90;
export const MIN_UNANSWERED = 2;

const isoMax = (a, b) => (!a ? b : !b ? a : (a > b ? a : b));

/* Would this push have gone to this subscription? The same test latestPushFor uses to hand a phone its alert, plus
   a phone's frozen category list (push dispatch honours it, NEW_ORDER excepted). */
function heardBy(rules, ev, sub) {
  const cat = ev.push_category;
  const forMe = recipientsFor(rules, cat, ev.owner).includes(sub.identity) ||
    (ev.owner === sub.identity && (sub.identity !== 'OPERATOR' || lyleHears(cat)));
  if (!forMe) return false;
  if (!sub.categories_json || cat === 'NEW_ORDER') return true;
  try {
    const l = JSON.parse(sub.categories_json);
    return l.indexOf(cat) !== -1 || (cat === 'REVIEW_LOW' && l.indexOf('CUSTOMER_COMPLAINT') !== -1);
  } catch { return true; }
}

/* For each subscription ({ id, identity, created_at, categories_json }): when it last answered a push, how many
   pushes for it have gone unanswered since, from when, and whether that makes it SILENT. */
export async function phoneAnswers(db, subs, { now = Date.now(), rules = null } = {}) {
  const out = new Map();
  const list = (subs || []).filter((s) => s && s.id);
  if (!list.length) return out;
  const R = rules || await readRules(db);
  const { results: claims = [] } = await db.prepare(
    `SELECT key, updated_at FROM operator_settings WHERE key IN (${list.map(() => '?').join(',')})`)
    .bind(...list.map((s) => 'push_claims:' + s.id)).all().catch(() => ({ results: [] }));
  const answered = new Map(claims.map((c) => [String(c.key).slice('push_claims:'.length), c.updated_at || null]));
  const t = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'push_test_last'`).first().catch(() => null);
  let test = null; try { test = t ? JSON.parse(t.value_json) : null; } catch { test = null; }
  for (const sub of list) {
    const answeredAt = answered.get(sub.id) || null;
    const floor = isoMax(answeredAt, sub.created_at || null) || '';
    const { results: pushed = [] } = await db.prepare(
      `SELECT push_category, owner, pushed_at FROM operator_events
        WHERE pushed_at IS NOT NULL AND pushed_at > ? ORDER BY pushed_at ASC LIMIT 200`)
      .bind(floor).all().catch(() => ({ results: [] }));
    const mine = pushed.filter((ev) => heardBy(R, ev, sub)).map((ev) => String(ev.pushed_at));
    if (test && test.at && String(test.at) > floor &&
        (!test.identity || test.identity === sub.identity || test.identity === 'ADMIN')) mine.push(String(test.at));
    mine.sort();
    const since = mine[0] || null;
    const silent = mine.length >= MIN_UNANSWERED && !!since &&
      (now - Date.parse(since)) > ANSWER_GRACE_MINUTES * 60000;
    out.set(sub.id, { answered_at: answeredAt, unanswered: mine.length, unanswered_since: since, silent });
  }
  return out;
}
