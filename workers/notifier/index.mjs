/* THE NOTIFIER — the smallest possible companion Worker (5.0H.64).
 *
 * WHY A SECOND WORKER AT ALL. HSF is Cloudflare Pages plus Pages Functions, and
 * Pages Functions have no scheduled handler: nothing in the Pages product can
 * wake up on its own and ask "is anything due?". A notification that only fires
 * while somebody has the Operator app open is not a notification.
 *
 * So this exists, and it is deliberately tiny. It has one job, one binding, and
 * no routes:
 *
 *   1. find follow-ups that are due and have not been buzzed about
 *   2. send one bodiless Web Push per subscribed Operator phone
 *   3. write down that it did, so the next run does not do it again
 *
 * WHAT IT IS NOT. Not a second copy of the product. It shares the same D1 and
 * the same `follow-up.mjs` rule as the Pages app, so there is exactly one
 * definition of "due" — a second one would drift, and the first Saturday it
 * drifted nobody would know which was right.
 *
 * IT NEVER CLOSES AN OBLIGATION. A follow-up stays due until a person records
 * that they sent the text. Push is a tap on the shoulder and nothing more: if
 * every phone is unreachable, if the keys are missing, if the whole thing is
 * broken, the work is still on TODAY where it always was.
 *
 * FAIL-SAFE BY DEFAULT. With no VAPID private key bound it does nothing at all
 * and says so. A misconfigured notifier is silent, never noisy.
 */

import { followUpsDue } from '../../functions/_lib/follow-up.mjs';
import { sendPush, VAPID_PUBLIC_KEY } from '../../functions/_lib/web-push.mjs';
import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';

const CATEGORY = 'CUSTOMER_FOLLOW_UP_DUE';

/* THE DAY-AFTER FOLLOW-UP IS NO LONGER A PUSH (owner decision, OCP1, 2026-09-22).
 *
 * It is important and it is never urgent: it waits in TODAY's one follow-up queue. The machinery
 * below — dedupe, bounded retries, dead-phone handling — is kept intact and tested, because it is
 * exactly the machinery the new alerts reuse, and because turning this back on is one constant.
 *
 * WHAT THIS WORKER DOES NOW, every fifteen minutes: bring the Operator event feed up to date and
 * send any fresh alert that is waiting (operator-events.mjs). Pages Functions have no clock of
 * their own; this cron is the heartbeat that notices a staffing shortage or a stalled order sync
 * on a day nobody opens the app. */
export const PUSH_FOLLOW_UPS = false;

/* HOW MANY CRON ROUNDS AN UNDELIVERED ALERT IS RETRIED (5.0H.66).
 *
 * At a quarter-hour cron this is two hours of trying. Long enough to ride out a
 * push service having a bad afternoon; short enough that a permanently broken
 * endpoint is not poked until next Saturday. TODAY still shows the work either
 * way — push is the convenience, never the record. */
const ROUND_LIMIT = 8;

/* Fifteen minutes is plenty for "about a day later". The obligation has already
   waited twenty-four hours; another quarter of an hour is not the problem, and
   a tighter cadence buys nothing but requests. */
export default {
  async scheduled(event, env, ctx) {
    /* A scheduled run that throws is invisible. Logging the outcome — counts
       only — is what makes a silent notifier diagnosable. */
    ctx.waitUntil(run(env).then(
      (out) => { console.log('notifier', JSON.stringify(out)); },
      (e) => { console.log('notifier threw', String((e && e.message) || e)); }
    ));
  },

  /* A manual trigger, for the owner and for a test. Guarded by the same
     operator secret the rest of the product uses, so it is not a public button
     that makes phones buzz. */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/run') return new Response('Not found', { status: 404 });
    const auth = request.headers.get('Authorization') || '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (!env.HSF_OPERATOR_TOKEN || token !== env.HSF_OPERATOR_TOKEN) {
      return new Response('Unauthorized', { status: 401 });
    }
    /* OBSERVABILITY WITHOUT PII (5.0H.64 → 5.0H.65). A scheduled job nobody can
       see is a job nobody can fix. This reports what it scanned, what it sent
       and what went wrong — counts and error strings only, never a customer.
       An exception is returned rather than thrown, because a Worker that throws
       gives Cloudflare's error page and no explanation at all. */
    try {
      const out = await run(env);
      return new Response(JSON.stringify(out, null, 1),
        { headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({
        ok: false, reason: 'THREW',
        error: String((e && e.message) || e),
        stack: String((e && e.stack) || '').split('\n').slice(0, 4).join(' | ')
      }, null, 1), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }
};

/* `dueFn` defaults to the real rule and exists so this Worker can be driven
   without a database. That is dependency injection rather than a test seam: the
   notifier's own logic — dedupe, dead-subscription handling, category filtering
   — is worth testing on its own, and wiring a full D1 to do it would test the
   query instead of the scheduler. The default is the production path and no
   caller in production passes anything else. */
export async function run(env, { now = Date.now(), fetchImpl = fetch,
                                 dueFn = followUpsDue, followUps = PUSH_FOLLOW_UPS,
                                 events = true } = {}) {
  const db = env.DB;
  if (!db) return { ok: false, reason: 'NO_DATABASE' };

  /* The feed and its alerts first: they are what this cron is for now. Never allowed to stop the
     rest of the run, and never allowed to throw out of a scheduled handler. */
  let alerts = null;
  if (events) {
    alerts = await syncOperatorEvents(db, env, { now: new Date(now).toISOString(), throttle: false })
      .then((r) => ({ activated: r.activated.length, pushed: r.pushed.length,
                      delivered: r.pushed.reduce((n, p) => n + (p.delivered || 0), 0) }))
      .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  }
  if (!followUps) {
    return { ok: true, configured: !!env.HSF_VAPID_PRIVATE_KEY, follow_ups: 'FEED_ONLY', alerts, sent: 0 };
  }

  const priv = env.HSF_VAPID_PRIVATE_KEY;
  if (!priv) {
    /* Not an error worth shouting about — it is the state the product ships in
       until somebody sets the secret. Silent and honest. */
    return { ok: true, configured: false, reason: 'NO_VAPID_KEY', sent: 0 };
  }

  let due = [];
  try { due = await dueFn(db, { now }); } catch (e) {
    return { ok: false, reason: 'DUE_QUERY_FAILED', error: String(e.message || e) };
  }
  if (!due.length) return { ok: true, configured: true, due: 0, sent: 0 };

  /* Which of these has already been buzzed about. One query, not one per item. */
  const ids = due.map((d) => d.route_stop_id);
  const ph = ids.map(() => '?').join(',');
  /* A NOTIFICATION THAT WAS TRIED IS NOT A NOTIFICATION THAT HAPPENED (5.0H.66).
   *
   * This read `attempted > 0`: any row where a send had been ATTEMPTED counted
   * as already buzzed. So one cron minute in which every push service happened
   * to answer 503 — one bad minute at Apple, one flaky tunnel — silenced that
   * follow-up permanently. Push exists precisely so Harlan can put the phone
   * down after SEND; an alert that quietly never comes is the whole feature
   * failing in the one direction nobody would notice.
   *
   * `delivered > 0` is the honest test. A push service ACCEPTED it, or it did
   * not happen and will be tried again.
   *
   * (The earlier `attempted > 0` fixed a different bug — rows written when
   * there were no subscriptions at all. That case is handled below by not
   * writing a row, so this can safely become the stricter test.)
   *
   * ROUNDS BOUND THE RETRY. Without a limit an endpoint that is broken rather
   * than busy would be poked every fifteen minutes until Saturday. After
   * ROUND_LIMIT the notifier stops trying — and `rounds` is reset to zero when
   * a new phone subscribes, so a genuinely new listener still hears about a
   * follow-up that nobody ever received. */
  const { results: already = [] } = await db.prepare(
    `SELECT subject_id, delivered, rounds FROM notification_sends
      WHERE category = ? AND subject_type = 'route_stop' AND subject_id IN (${ph})`
  ).bind(CATEGORY, ...ids).all();
  const ledger = new Map(already.map((r) => [r.subject_id, r]));
  const settled = (id) => {
    const row = ledger.get(id);
    if (!row) return false;
    if (Number(row.delivered) > 0) return true;               // somebody got it
    return Number(row.rounds || 0) >= ROUND_LIMIT;            // tried enough
  };
  const fresh = due.filter((d) => !settled(d.route_stop_id));
  if (!fresh.length) return { ok: true, configured: true, due: due.length, sent: 0, all_seen: true };

  const { results: subs = [] } = await db.prepare(
    /* The column is `categories_json`, not `categories` — the schema has said so
       since migration 0006 and this asked for the wrong name. It reached
       production because the notifier's own suite drives `run()` with a fake
       database that answered whatever it was asked; only a real D1 knew the
       difference. The fake now models the real column name. */
    `SELECT id, endpoint, categories_json AS categories
       FROM push_subscriptions WHERE active = 1`
  ).all();
  const wanted = subs.filter((s) => {
    if (!s.categories) return true;
    try { return JSON.parse(s.categories).indexOf(CATEGORY) !== -1; } catch { return true; }
  });

  /* NOTHING TO SEND TO IS NOT THE SAME AS ALREADY SENT (5.0H.65).
   *
   * Production found this the first time it ran: with zero subscriptions the
   * loop below still wrote a ledger row for every due follow-up, marking them
   * buzzed. The moment Harlan enabled notifications, the first two would have
   * been silently skipped for ever — the exact failure the ledger exists to
   * prevent, pointed the wrong way.
   *
   * The ledger is a spam guard, and there is no spam to guard against when
   * there is nobody to spam. */
  if (!wanted.length) {
    return { ok: true, configured: true, due: due.length, fresh: fresh.length,
             subscriptions: 0, sent: 0, note: 'no phone has enabled notifications' };
  }

  const ts = new Date(now).toISOString();
  let sent = 0;

  for (const item of fresh) {
    let attempted = 0, delivered = 0, lastError = null;

    for (const sub of wanted) {
      attempted += 1;
      const r = await sendPush({
        subscription: { endpoint: sub.endpoint },
        privateKeyD: priv,
        /* The public half may be overridden by binding, which is what makes a
           key rotation a config change rather than a deploy. The constant in
           source is the current pair and is not a secret. */
        publicKey: env.HSF_VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY,
        subject: env.HSF_VAPID_SUBJECT, fetchImpl, now
      });
      if (r.ok) { delivered += 1; continue; }
      lastError = r.reason + (r.status ? ' ' + r.status : '');
      /* A PHONE IS ONLY UNSUBSCRIBED ON A REAL 404/410. A 500 or a timeout is
         the push service having a bad minute, and switching a real Operator's
         notifications off for that would be worse than the missed buzz. */
      if (r.dead) {
        await db.prepare(`UPDATE push_subscriptions SET active = 0 WHERE id = ?`)
          .bind(sub.id).run().catch(() => null);
      }
    }

    /* THE LEDGER RECORDS WHAT HAPPENED, AND KEEPS COUNTING (5.0H.66).
     *
     * `DO NOTHING` was right when a single attempt settled the question for
     * ever. Now an undelivered row is a row that will be tried again, so the
     * write has to accumulate: one more round, the running totals, and the last
     * error, so that a person reading the table can tell "nobody has
     * subscribed" from "Apple refused us fourteen times".
     *
     * `delivered` is what the dedupe reads, and it only ever goes up. */
    await db.prepare(
      `INSERT INTO notification_sends
         (id, category, subject_type, subject_id, sent_at, attempted, delivered,
          last_error, rounds, last_attempt_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,1,?,?)
       ON CONFLICT(category, subject_type, subject_id) DO UPDATE SET
         attempted       = notification_sends.attempted + excluded.attempted,
         delivered       = notification_sends.delivered + excluded.delivered,
         rounds          = notification_sends.rounds + 1,
         last_attempt_at = excluded.last_attempt_at,
         last_error      = excluded.last_error,
         /* The FIRST time anybody actually got it is the interesting time, so
            it is only stamped on a round that delivered something. */
         sent_at         = CASE WHEN notification_sends.delivered = 0 AND excluded.delivered > 0
                                THEN excluded.sent_at ELSE notification_sends.sent_at END`
    ).bind('nsend-' + item.route_stop_id + '-' + CATEGORY, CATEGORY, 'route_stop',
      item.route_stop_id, ts, attempted, delivered, lastError, ts, ts).run();

    if (delivered) sent += 1;
  }

  return { ok: true, configured: true, due: due.length, fresh: fresh.length,
           subscriptions: wanted.length, sent,
           /* Honest about the difference between "nothing to do" and "tried and
              nobody took it", because those need opposite responses. */
           undelivered: fresh.length - sent };
}
