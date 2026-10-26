/* THE NOTIFIER: the smallest possible companion Worker (5.0H.64; day-after-1 2026-10-11).
 *
 * WHY A SECOND WORKER AT ALL. HSF is Cloudflare Pages plus Pages Functions, and Pages Functions have no
 * scheduled handler: nothing in the Pages product can wake up on its own and ask "is anything due?". An
 * alert that only fires while somebody has the Operator app open is not an alert.
 *
 * So this exists, and it is deliberately tiny. It has one job, one binding, and no routes: every fifteen
 * minutes, bring the Operator event feed up to date and send any fresh alert that is waiting
 * (operator-events.mjs), and raise and send the drivers' own day-before alerts (driver-notify.mjs). It also reads new
 * Google reviews (google-reviews-feed.mjs, review-feed-1) when the GBP_* secrets are set.
 * This cron is the heartbeat that notices a staffing shortage or a stalled order sync
 * on a day nobody opens the app.
 *
 * THE ORDER-SYNC CHECK RUNS HERE FIRST (order-sync-30min, 2026-10-17). The comment above was not true: the alert
 * feed is built from the open obligations, and the ORDER SYNC IS OFF obligation was only ever raised by a TODAY
 * load. A bridge that died on a day nobody opened the app raised nothing, so nothing buzzed. Each run now asks
 * whether intake is working (obligations.mjs syncOrderSyncHealth: half an hour of silence while HSF is open,
 * three hours at night) before the feed is brought up to date, so a dead bridge reaches Bray within about
 * forty-five minutes in the day whether or not anybody is looking.
 *
 * IT USED TO PUSH THE 24-HOUR CHECK-IN TOO. That was switched off by the owner in 2026-09-22 ("important and
 * never urgent: it waits in TODAY's one follow-up queue"), and in day-after-1 the system it read
 * (follow-up.mjs, COMPLETE plus 24 hours) was deleted, so the per-follow-up push loop, its notification_sends
 * ledger writes and its tests went with it. The day-after texts are one card on TODAY (DAY-AFTER TEXTS) and are
 * never notified.
 *
 * IT NEVER CLOSES AN OBLIGATION and never writes a customer communication. Push is a tap on the shoulder and
 * nothing more: if every phone is unreachable, if the keys are missing, if the whole thing is broken, the
 * work is still on TODAY where it always was.
 *
 * FAIL-SAFE BY DEFAULT. With no VAPID private key bound the alert sender does nothing and says so. A
 * misconfigured notifier is silent, never noisy.
 */

import { syncOperatorEvents } from '../../functions/_lib/operator-events.mjs';
import { syncOrderSyncHealth } from '../../functions/_lib/obligations.mjs';
import { dayAfterAggregate } from '../../functions/_lib/day-after-notify.mjs';
import { runLocationRetention } from '../../functions/_lib/location-retention.mjs';
import { driverAlertsTick } from '../../functions/_lib/driver-notify.mjs';
import { syncGoogleReviews } from '../../functions/_lib/google-reviews-feed.mjs';
import { closeStaleSessions } from '../../functions/_lib/tracking.mjs';

export default {
  async scheduled(event, env, ctx) {
    /* A scheduled run that throws is invisible. Logging the outcome (counts only) is what makes a silent
       notifier diagnosable. */
    ctx.waitUntil(run(env).then(
      (out) => { console.log('notifier', JSON.stringify(out)); },
      (e) => { console.log('notifier threw', String((e && e.message) || e)); }
    ));
  },

  /* A manual trigger, for the owner and for a test. Guarded by the same operator secret the rest of the
     product uses, so it is not a public button that makes phones buzz. */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/run') return new Response('Not found', { status: 404 });
    const auth = request.headers.get('Authorization') || '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (!env.HSF_OPERATOR_TOKEN || token !== env.HSF_OPERATOR_TOKEN) {
      return new Response('Unauthorized', { status: 401 });
    }
    /* OBSERVABILITY WITHOUT PII. A scheduled job nobody can see is a job nobody can fix. This reports what it
       did and what went wrong: counts and error strings only, never a customer. An exception is returned
       rather than thrown, because a Worker that throws gives Cloudflare's error page and no explanation. */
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

export async function run(env, { now = Date.now() } = {}) {
  const db = env.DB;
  if (!db) return { ok: false, reason: 'NO_DATABASE' };
  /* Never allowed to throw out of a scheduled handler. */
  const orderSync = await syncOrderSyncHealth(db, { now })
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  const alerts = await syncOperatorEvents(db, env, { now: new Date(now).toISOString(), throttle: false })
    .then((r) => ({ activated: r.activated.length, pushed: r.pushed.length,
                    delivered: r.pushed.reduce((n, p) => n + (p.delivered || 0), 0) }))
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  /* THE DAY-AFTER MORNING AGGREGATE (notify-deeplink-1): one push each Eastern morning to the owner of the
     work, raised here and nowhere else. It decides for itself whether it is the morning and whether there
     is anything to say; a pass outside 8 AM to noon Eastern does nothing. */
  const dayAfter = await dayAfterAggregate(db, env, { now: new Date(now).toISOString() })
    .then((r) => ({ skipped: r.skipped || null, raised: !!r.raised, count: r.count || 0 }))
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  /* RAW LOCATION RETENTION (location-retention-summarize-1): summarize each old day, then delete its raw positions.
     Does nothing at all until the owner sets location.raw_retention_days; once a day it makes one bounded pass (more
     often only while the last pass stopped at its bound). Counts only in the result, which is the log line. */
  const locationRetention = await runLocationRetention(db, { now })
    .then((r) => (r.ran
      ? { ran: true, built: r.summaries_built, failed: r.summaries_failed, held: r.held, late_rows: r.late_rows,
          days_deleted: r.driver_days_deleted, deleted: r.deleted, more: r.more, errors: r.errors }
      : { ran: false, reason: r.reason }))
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  /* LOCATION SESSIONS NOBODY CLOSED (ops-fixes-1): the NOW screen used to close them by reading them. */
  const sessions = await closeStaleSessions(db, { now })
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  /* THE DRIVERS' OWN ALERTS (driver-push-1): 9 AM the day before his route day and 7 PM the night before (only if he
     has not prepared), raised here and nowhere else, and any route notice the approval could not send itself (held
     by quiet hours, or raised where no signing key was bound). Each to that driver only (driver-notify.mjs). */
  const drivers = await driverAlertsTick(db, env, { now })
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  /* NEW GOOGLE REVIEWS (review-feed-1): read the HSF profile's reviews, store each once, and match the new ones to a
     customer delivered to in the 30 days before (google-reviews-feed.mjs). Never more often than every 15 minutes (it
     refuses a pass inside 14 minutes of the last). Without the three GBP_* secrets it is one line, "not connected", and
     writes nothing. Counts only in the log line, never a reviewer or a customer. */
  const reviews = await syncGoogleReviews(db, env, { now, trigger: 'CRON' })
    .then((r) => (r.connected === false ? { connected: false }
      : { ok: r.ok, skipped: r.skipped || null, fetched: r.fetched, new: r.new, updated: r.updated, deleted: r.deleted,
          sure: r.sure, unsure: r.unsure, none: r.none, bonuses: r.bonuses, error: r.error || null }))
    .catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) }));
  return { ok: true, configured: !!env.HSF_VAPID_PRIVATE_KEY, order_sync: orderSync, alerts, day_after: dayAfter,
           location_retention: locationRetention, location_sessions: sessions, drivers, reviews, sent: 0 };
}
