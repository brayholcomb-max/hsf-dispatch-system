/* /api/operator/today — the active-day surface, and the answer to one question:
   what actually needs Bray or Harlan right now?

   The bar for appearing in NEEDS YOU is deliberately high. A delivery that goes
   normally produces nothing here — no card for a completed stop, no card for an
   ETA, no card for a route that synced. If everything is fine this list is
   empty, and an empty list is the product working.

     GET ?date=YYYY-MM-DD  (defaults to today) */

import { DRIVER_REQUEST_DAYS } from '../../_lib/pair-requests.mjs';
import { loadWoodsByRoute } from '../../_lib/load-wood.mjs';
import { handler, ok, requireDb, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { assignOwnership, isMine, OWNERS } from '../../_lib/task-ownership.mjs';
import { backOfficeNeeds } from '../../_lib/back-office.mjs';
import { convergeLedger } from '../../_lib/money-truth.mjs';
import { dollarStringFromCents } from '../../_lib/db.mjs';
import { getStandardsByRev } from '../../_lib/standards.mjs';
import { expectedStopCents, ADJUSTED_SQL } from '../../_lib/money-by-driver.mjs';
import { refreshStaffingInBackground, staffingFreshness } from '../../_lib/staffing-refresh.mjs';
import { customerMessagesDue } from '../../_lib/messages.mjs';
import { deriveObligations, openObligations, openObligationCount } from '../../_lib/obligations.mjs';
import { liveProgress } from '../../_lib/reprediction.mjs';
import { workStateFor } from '../../_lib/work-state.mjs';
import { saysAboutOpenCloseout } from '../../_lib/day-close.mjs';
import { deliveryStatesForDate } from '../../_lib/delivery-state.mjs';
import { unfinishedStops, saysAbout, needsAPerson } from '../../_lib/unfinished-stops.mjs';
import { convergeCompletedDeliveries, findContradictions, historicalQuestions } from '../../_lib/reconcile.mjs';
import { phonesNotReady, phoneReadinessForDay, currentDriverGeneration } from '../../_lib/phone-readiness.mjs';
import { raiseDistanceObligations } from './distance.js';
import { describeException } from '../../_lib/exception-cards.mjs';
import { businessToday, businessDate, businessClock } from '../../_lib/business-date.mjs';
import { coalescingDb } from '../../_lib/d1-coalesce.mjs';
import { evaluatePromiseRisk, dispatchPushes, eventsInBackground } from '../../_lib/operator-events.mjs';
import { dayMoneyOpen, openMoneyWords } from '../../_lib/day-money.mjs';
import { oneCardPerCustomer, alsoWords, concernKeyOf } from '../../_lib/customer-concern.mjs';
import { routesNotStarted } from '../../_lib/route-not-started.mjs';
import { barnWatch, lateBarnCardWords } from '../../_lib/barn-on-time.mjs';
import { routeProgress, stalledCardWords, runningLateCustomers } from '../../_lib/stalled-drivers.mjs';
import { cardKeysOfNeed } from '../../_lib/notify-rules.mjs';
import { snoozedTasks, isSnoozed } from '../../_lib/task-actions.mjs';
import { dueTodayCount, dueWords } from '../../_lib/reorder-notify.mjs';
import { dayCard, foldDayCards, planStageLabel, nextDeliveryDay } from '../../_lib/day-cycle.mjs';
import { storedStaffing } from '../../_lib/staffing-refresh.mjs';
import { properFirstName, customerSalutation } from '../../_lib/customer-name.mjs';
import { zelleCheck, ZELLE_EMAIL } from '../../_lib/zelle.mjs';
import { payLaterAtSql, payLinkAtSql, awaitingWords } from '../../_lib/pay-later.mjs';
import { unpaidFollowUpText } from '../../_lib/money-texts.mjs';
import { senderPhrase } from '../../_lib/sender-identity.mjs';
import { noPackageText, fillHint, hasNoPackage } from '../../_lib/no-package.mjs';
import { locationProblems } from '../../_lib/location-permission.mjs';
import { gearNotConfirmed } from '../../_lib/gear-check.mjs';
import { routeChangeTexts, changeCardWords, CARD_TYPE as ROUTE_CHANGE_CARD } from '../../_lib/route-change-notice.mjs';
import { testNowMs } from '../../_lib/send-check.mjs';
import { addressTruthOf } from '../../_lib/address-truth.mjs';
import { nudgeSchedule, nudgeText, agoWords, inWords, NUDGE_TYPE, NO_PACKAGE_ASKED } from '../../_lib/customer-waits.mjs';
import { RIDE_ALONG_WORDS } from '../../_lib/first-routes.mjs';
import { readBooksSummary, storeBooksSummary, openBookDays } from '../../_lib/books.mjs';
import { presentToday, presentReads } from '../../_lib/today-present.mjs';
import { feedConfig } from '../../_lib/google-reviews-feed.mjs';
import { quoStatus } from '../../_lib/quo.mjs';
import { countUnread, undeliveredSends } from '../../_lib/quo-inbox.mjs';
import { liveSeniors, balanceWords, salutationOf, attachPieces } from '../../_lib/senior-loads.mjs';
import { seniorRemainingTexts } from '../../_lib/senior-remaining.mjs';

/* Ordered worst-first. Hard commitments outrank soft preferences, and anything
   involving money or a person's safety outranks scheduling. */
const SEVERITY_RANK = { CRITICAL: 0, HARD: 1, WARN: 2, INFO: 3 };

export const onRequestGet = handler(async (context) => {
  const startedMs = Date.now();
  const { denied, db: rawDb, actor } = await requireOperator(context);
  if (denied) return denied;
  const identity = (actor && actor.identity) || null;

  /* TODAY ASKS ITS QUESTIONS TOGETHER (OCP1, 2026-09-22).

     Measured on production: 161 D1 round trips on an ordinary Monday, every one awaited before
     the next was sent, at ~45 ms each — 7.6–8.0 s before Lyle saw anything. The SQL was never
     the cost. From here on the screen is built in a few phases, and inside each phase every
     independent read is started at once; `coalescingDb` sends reads started together as one
     `db.batch()`. The phases are the dependencies that are real:

       1. derive the obligations (and the long-distance card) — writes;
       2. read the day: everything the cards below are made from;
       3. converge completed deliveries and the ledger — writes, in the old order;
       4. read what depends on that: phones, the back office, the Saturday stage.

     Cards are still added in the old order, so the list reads exactly as it did. */
  /* ?trace=1 under test controls only: the trip-by-trip trace in perf (today-speed-2). */
  const traceOn = testControlsEnabled(context.env) && new URL(context.request.url).searchParams.get('trace') === '1';
  const db = coalescingDb(rawDb, { trace: traceOn });
  const quiet = (p) => { p.catch(() => {}); return p; };

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();
  /* VIEW ALL (notify-deeplink-1): the other owner's cards too. The default TODAY is the viewer's own
     (task-ownership.mjs) plus what is shared; this is the same list without the split. */
  const viewAll = url.searchParams.get('view') === 'all';
  /* ?uncut=1 under test controls only (security-1 gate): the actionable band without its forty-card cap, so a suite
     that checks what one card says is not decided by how crowded the gate's shared database happens to be. Off in
     production, where test controls are off. */
  const uncut = testControlsEnabled(context.env) && url.searchParams.get('uncut') === '1';
  /* SNOOZED TASKS (task-actions.mjs): hidden here and from the day's NEXT until their time comes. */
  const snoozedP = snoozedTasks(db).catch(() => new Map());

  /* HOW LONG A DRIVE BACK IS ALLOWED TO TAKE before an unclosed day becomes
     Harlan's problem. Ninety minutes covers the longest run HSF does plus
     unloading, so an ordinary Saturday never produces this card at all. */
  const CLOSEOUT_GRACE_MINUTES = 90;
  const tomorrow = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);

  /* 5.0H — obligations are derived once, here, and everything downstream reads
     the same rows. Before this, TODAY computed its own reminders and a future
     notification layer would have computed slightly different ones. */
  /* A LONG ADDRESS IS A DECISION, RAISED WHERE EVERY OTHER DECISION IS
     (5.0H.58, Phase 6). Deduplicated by raiseMany: an open obligation for the
     same order is updated rather than added to, so a recompute on every TODAY
     load cannot pile up identical cards. It raises and closes only its own type,
     so it runs beside the derivation rather than after it. */
  const distanceP = raiseDistanceObligations(db).catch(() => { /* never blocks the screen */ });
  /* TEST CONTROLS ONLY: a fixture order is seconds old, and the NO_PACKAGE card waits a few minutes for the
     website's complete twin row (no-package.mjs). The override exists only where HSF_TEST_CONTROLS is set. */
  const settleParam = new URL(context.request.url).searchParams.get('no_package_settle_minutes');
  await deriveObligations(db, testControlsEnabled(context.env) && /^\d{1,4}$/.test(String(settleParam || ''))
    ? { date, noPackageSettleMinutes: Number(settleParam) } : { date });
  await distanceP;
  /* STAFFING FOLLOWS THE DAY (CR1): recomputed in the background only if what it
     depends on changed. See staffing-refresh.mjs. It gets the plain binding: a
     background solve has its own pace and must never hold TODAY's batches. */
  const staffingJob = refreshStaffingInBackground(context, rawDb);
  /* WHAT CHANGED is recorded after the response, once the staffing answer has had its chance to
     move — never while Lyle waits (operator-events.mjs). */
  eventsInBackground(context, rawDb, { after: staffingJob });
  /* THE BOOKS CARD (books-rhythm-1): the open days and what is owed, read beside everything else, and only for a viewer
     whose TODAY carries the back office (Bray, or a view of everything). Lyle's TODAY never asks. */
  const booksWanted = viewAll || identity !== OWNERS.LYLE;
  /* The kept answer is used only while the open days are the same days (one cheap read, batched with the others): a day
     that just became owed, or was closed somewhere else, is worked out again here rather than shown one load late. */
  /* When the kept answer is missing or about other days, TODAY never works it out while Lyle or Bray waits (it reads every
     open day's close-out: a dozen round trips a day). It says what it knows now, "Books to close: N days", and the amounts
     are worked out beside the response for the next load. */
  let booksRefresh = false;
  const booksP = booksWanted
    ? quiet(Promise.all([readBooksSummary(db, { today: businessToday() }), openBookDays(db, { today: businessToday() })]).then(([s, open]) => {
        booksRefresh = true;
        if (s && JSON.stringify(s.dates || []) === JSON.stringify(open)) return s;
        return open.length ? { days: open.length, dates: open, from: open[0], to: open[open.length - 1], owed_cents: null, drivers: null, hours_missing: 0, provisional: true }
          : { days: 0, dates: [], owed_cents: 0, drivers: 0, hours_missing: 0 }; }).catch(() => null))
    : Promise.resolve(null);

  /* ---- PHASE 2: every read the cards are made from, started together ---- */
  const bizToday = businessToday();
  const tmr = new Date(Date.parse(bizToday + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  let snoozedObligations = 0;
  const obligationsP = quiet(Promise.all([openObligations(db), snoozedP]).then(([obls, sn]) => {
    if (!sn.size) return obls;
    const kept = obls.filter((o) => !sn.has('obl:' + o.id));
    snoozedObligations = obls.length - kept.length;
    return kept;
  }));
  /* The real number, even though only the worst few hundred were read. */
  const obligationTotalP = quiet(openObligationCount(db));
  /* Hashes only — nothing is solved here — and only when a staffing card is on screen. */
  const staleP = obligationsP.then((obls) => obls.some((o) => o.type === 'DAY_STAFFING')
    ? staffingFreshness(db) : new Set()).catch(() => new Set());
  /* WORK THAT BELONGS BEFORE A DAY RUNS, FOR A DAY THAT ALREADY RAN (DP1). A staffing card, an
     outreach card or a shift change for today, once a driver has left, a delivery is done or a day is
     closed — or for any day already behind us — is not something Lyle can act on. The closed
     Wednesday kept "STAFFING READY — GETTING TIGHT" and "Check who could drive" on TODAY. One read,
     only when such a card exists, started with the others. */
  /* DRIVER_START_ASSUMED (promise-arrival-1): asking a driver what time he can be at the barn is pre-run work too. */
  const PRE_RUN = new Set(['DAY_STAFFING', 'DRIVER_OUTREACH', 'DRIVER_SHIFT_CHANGED', 'DRIVER_COMMITMENT_CHANGED',
    'DRIVER_START_ASSUMED']);
  const preRunDay = (o) => {
    if (!PRE_RUN.has(o.type)) return null;
    const d = String(o.entity_id || '').split('|')[0];
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  };
  const spentP = obligationsP.then(async (obls) => {
    const days = [...new Set(obls.map(preRunDay).filter((d) => d && d <= bizToday))];
    const spent = new Set(days.filter((d) => d < bizToday));
    if (days.includes(bizToday)) {
      const row = await db.prepare(
        `SELECT (EXISTS (SELECT 1 FROM routes r WHERE r.route_date = ? AND r.status = 'APPROVED'
                   AND (EXISTS (SELECT 1 FROM route_departures dep WHERE dep.route_id = r.id AND dep.departed_at IS NOT NULL)
                        OR EXISTS (SELECT 1 FROM route_stops s WHERE s.route_id = r.id AND UPPER(s.status) = 'COMPLETE')
                        OR EXISTS (SELECT 1 FROM route_day_close c WHERE c.route_id = r.id)))
                OR EXISTS (SELECT 1 FROM operator_obligations b WHERE b.type = 'DAY_REVIEW'
                   AND b.entity_type = 'delivery_date' AND b.entity_id = ? AND b.completed_at IS NOT NULL)) AS ran`
      ).bind(bizToday, bizToday).first().catch(() => null);
      if (row && Number(row.ran)) spent.add(bizToday);
    }
    return spent;
  }).catch(() => new Set());
  const messagesDueP = quiet(customerMessagesDue(db));
  const waitingP = db.prepare(
    `SELECT COUNT(*) AS n FROM orders o
      WHERE COALESCE(o.planned_date, o.requested_date) = ?
        AND o.order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND NOT EXISTS (
          SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
           WHERE s.order_id = o.id AND r.route_date = ? AND r.status = 'APPROVED'
             AND s.status != 'CANCELED')`).bind(tmr, tmr).first().catch(() => null);
  const routesP = quiet(db.prepare(
    `SELECT r.*, d.display_name AS driver_name, d.training_status, d.phone AS driver_phone,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stop_count,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id AND s.status = 'COMPLETE') AS done_count,
            (SELECT COUNT(*) FROM driver_devices dv WHERE dv.driver_id = r.driver_id AND dv.active = 1) AS devices,
            (SELECT a.response FROM driver_availability a
              WHERE a.delivery_date = r.route_date AND a.driver_id = r.driver_id) AS availability,
            (SELECT COALESCE(SUM(COALESCE(o.amount_override_cents, o.amount_due_cents, 0)), 0)
               FROM route_stops s2 JOIN orders o ON o.id = s2.order_id
              WHERE s2.route_id = r.id AND s2.status != 'COMPLETE') AS open_cents,
            (SELECT COUNT(*) FROM route_stops s3
              WHERE s3.route_id = r.id AND s3.status != 'COMPLETE') AS open_stops,
            /* FIRST ROUTES (owner 2026-10-17): deliveries he finished on any EARLIER day. */
            (SELECT COUNT(*) FROM route_stops s4 JOIN routes r4 ON r4.id = s4.route_id
              WHERE r4.driver_id = r.driver_id AND s4.status = 'COMPLETE'
                AND r4.route_date < r.route_date) AS prior_completed
       FROM routes r
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status != 'CANCELED'
      ORDER BY d.display_name`
  ).bind(date).all());
  /* A DRIVER WHO HAS NOT LEFT BY THE PLANNED TIME (notify-lyle-1), only on the business today:
     on any other day there is no clock to be late against. Started with the other reads. */
  const notStartedP = quiet(date === bizToday ? routesNotStarted(db, { date }) : Promise.resolve([]));
  /* LATE TO THE BARN (on-time-1, owner 2026-11-06): no check-in by the told time + 10, a driver who said he is running
     late, or a late check-in he has not left from; with the customers it puts past their window. The business today only. */
  const lateBarnP = quiet(date === bizToday ? barnWatch(db, { date, nowMs: testNowMs(context), actor: identity }) : Promise.resolve([]));
  /* live-dispatch-1: a driver who has not moved on 20+ minutes after his last stop (one read, started with the others). */
  const progressP = quiet(date === bizToday ? routeProgress(db, { date, nowMs: testNowMs(context) }) : Promise.resolve({ rows: [], stalled: [] }));
  /* The reorder batch count, started with the other reads (today-speed-2). */
  const dueTodayP = quiet(date === bizToday ? dueTodayCount(db, date) : Promise.resolve(0));
  /* release-c location: a driver on this day's or the next day's route whose phone is not sharing location
     properly. Started with the other early reads. */
  const locationP = quiet(locationProblems(db, { days: [date, tomorrow] }));
  /* release-c gear: from 7 PM, a driver on tomorrow's route (or today's) who has not confirmed his wheelbarrow and
     strap. Judged on the clock, not on the day being looked at (the test clock only where test controls are on). */
  const gearP = quiet(gearNotConfirmed(db, { now: testNowMs(context) }));
  /* route-change-notice-1: a re-approval changed a driver's stops and his phone does not have it yet. The business
     today and tomorrow, on the clock (the test clock only where test controls are on), with the signed-in sender. */
  const changeNowMs = testNowMs(context);
  const changeToday = businessToday(changeNowMs);
  const routeChangeP = quiet(routeChangeTexts(db, { now: changeNowMs, identity,
    dates: [changeToday, new Date(Date.parse(changeToday + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)] }));
  /* WHAT EACH DRIVER IS DOING, read once and reused — and the moment the last
     delivery was recorded, for the ones whose closeout is still open. */
  const workP = quiet(routesP.then(async ({ results: rs = [] }) => {
    const works = await Promise.all(rs.map((r) => workStateFor(db, r.driver_id, { date })));
    const lasts = await Promise.all(rs.map((r, i) => works[i].state === 'DELIVERIES_DONE_CLOSEOUT_OPEN'
      ? db.prepare(
          `SELECT MAX(COALESCE(e.client_created_at, e.server_received_at)) AS at
             FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id
            WHERE s.route_id = ? AND e.event_type IN ('COMPLETE', 'DELIVERED')`
        ).bind(r.id).first()
      : null));
    return { works, lasts };
  }));
  const acceptedP = quiet(db.prepare(
    `SELECT COUNT(*) AS n FROM driver_availability WHERE delivery_date = ? AND response = 'YES'`
  ).bind(date).all());
  const doubledP = quiet(db.prepare(
    `SELECT v.id, v.label, v.created_at, d.id AS driver_id, d.display_name
       FROM driver_devices v JOIN drivers d ON d.id = v.driver_id
      WHERE v.active = 1 AND v.created_at > ?
        AND EXISTS (SELECT 1 FROM driver_devices v2
                     WHERE v2.driver_id = v.driver_id AND v2.active = 1
                       AND v2.created_at < v.created_at)
      ORDER BY v.created_at DESC`
  ).bind(new Date(Date.now() - 24 * 3600 * 1000).toISOString()).all());
  /* DRIVER PHONES WAITING FOR APPROVAL (security-1, owner 2026-11-29): a phone that chose a driver's name and
     gets nothing until an Operator approves it here. Read-only: lapsing a stale row is pair-requests' job. */
  const pendingDriverP = quiet(db.prepare(
    `SELECT r.id, r.driver_id, r.device_label, r.created_at, d.display_name,
            (SELECT COUNT(*) FROM driver_devices dv WHERE dv.driver_id = r.driver_id AND dv.active = 1) AS paired
       FROM driver_pair_requests r JOIN drivers d ON d.id = r.driver_id
      WHERE r.status = 'PENDING' AND r.expires_at > ? AND r.created_at > ? ORDER BY r.created_at`
  ).bind(new Date().toISOString(), new Date(Date.now() - DRIVER_REQUEST_DAYS * 86400000).toISOString()).all());
  const pendingOperatorP = quiet(db.prepare(
    `SELECT id, identity, device_label, created_at FROM operator_pair_requests
      WHERE status = 'PENDING' AND expires_at > ? ORDER BY created_at`
  ).bind(new Date().toISOString()).all());
  const problemsP = quiet(db.prepare(
    `SELECT e.id, e.type, e.severity, e.message, e.route_stop_id,
            o.customer_name, o.id AS order_id, o.order_status,
            s.status AS stop_status, r.route_date,
            (SELECT ce.event_payload_json FROM completion_events ce
              WHERE ce.route_stop_id = e.route_stop_id AND ce.event_type = 'REVIEW_STATUS'
              ORDER BY ce.server_received_at DESC LIMIT 1) AS review_json
       FROM exceptions e
       LEFT JOIN route_stops s ON s.id = e.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
       LEFT JOIN orders o ON o.id = s.order_id
      WHERE e.resolved = 0
      ORDER BY CASE e.severity WHEN 'CRITICAL' THEN 0 ELSE 1 END, e.created_at DESC`
  ).all());
  const moneyRowsP = quiet(db.prepare(
    `SELECT s.id AS route_stop_id, s.standards_rev, s.operational_snapshot_json,
            o.package, o.service, o.amount_due_cents, o.amount_override_cents, o.customer_name,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id,
            s.finalized_amount_cents,
            p.method, p.verified_amount_cents, p.custody_state,
            ${payLaterAtSql('s.id')} AS pay_later_at, ${payLinkAtSql('s.id')} AS pay_link_at,
            ${ADJUSTED_SQL} AS adjusted_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date = ? AND s.status = 'COMPLETE'`
  ).bind(date).all().then(async ({ results: rows = [] }) => {
    const stds = await Promise.all(rows.map((row) => getStandardsByRev(db, row.standards_rev)));
    return rows.map((row, i) => ({ row, std: stds[i] }));
  }));
  const bringingP = db.prepare(
    `SELECT c.delivery_date, c.load_index, c.ready_by_minutes,
            p.label AS place, d.display_name AS driver_name
       FROM reload_point_choices c
       JOIN load_points p ON p.id = c.load_point_id
       LEFT JOIN drivers d ON d.id = c.driver_id
      WHERE c.cleared_at IS NULL AND c.delivery_date >= ?
      ORDER BY c.delivery_date, c.load_index`
  ).bind(date).all().catch(() => ({ results: [] }));
  const checkedP = db.prepare(
    `SELECT value_json FROM operator_settings WHERE key = 'texts_checked'`
  ).first().catch(() => null);
  const openStopsP = quiet(unfinishedStops(db, { date }));
  /* QUO (quo-send-1): connected? new replies? texts Quo could not deliver? */
  const quoP = quoStatus(context.env, db).then(async (st) => (st.connected
    ? { st, unread: st.replies ? await countUnread(db) : 0, undelivered: (await undeliveredSends(db)).length }
    : { st, unread: 0, undelivered: 0 })).catch(() => ({ st: { connected: false }, unread: 0, undelivered: 0 }));

  const obligations = await obligationsP;
  const obligationTotal = await obligationTotalP;

  /* minutes past midnight → the way a person says it. */
  const fmtClock = (m) => {
    const h24 = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    return h + ':' + mm + (h24 < 12 ? ' AM' : ' PM');
  };

  /* "Sat Sep 5", not "2026-09-05". An ISO date beside a customer's name reads
     as a database, and the day of the week is the part a person actually uses. */
  const shortDate = (iso) => {
    const d = new Date(String(iso) + 'T12:00:00Z');
    return isNaN(d) ? String(iso)
      : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  };

  /* A DATE ON A CARD IS A DAY (OCP1). "Approve the 2026-09-26 route" reads as a database; the
     obligation keeps its ISO date (it is the record) and the card says "Sat, Sep 26". */
  const dayWords = (text) => String(text || '').replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => shortDate(m));

  const needs = [];
  const add = (severity, type, title, detail, extra) =>
    needs.push({ severity, type, title, detail, ...(extra || {}) });

  /* Anything the obligation engine knows about that the sections below do not
     already render — route approvals, stalled intake, unpaid follow-ups. */
  /* THE DAY-AFTER TEXTS ARE THE TOP CARD NOW (followups-card-1, owner 2026-10-17): "Yesterday's deliveries: N follow-up
     texts", one row per customer, drawn above everything on TODAY and NOW for Lyle and Bray alike from
     /api/operator/messages?view=followups. The old one-line card (Bray's only, DAY-AFTER TEXTS: N) is not drawn as well;
     the obligation itself is still derived (obligations.mjs) for the feed and the morning push. */
  const RENDERED_ELSEWHERE = new Set(['ACKNOWLEDGE', 'DAY_BEFORE', 'CUSTOMER_FOLLOW_UP']);
  const URGENCY_TO_SEVERITY = { CRITICAL: 'CRITICAL', HIGH: 'HARD', NORMAL: 'WARN', LOW: 'INFO' };
  /* ONE QUEUE, NOT ONE CARD PER REVIEW (OCP1). Production carried 168 "match this reviewer"
     obligations — every one a real record, and together a routine backlog that filled the
     reminder band and was counted as "158 more". A kind of work that exists once per review is
     one card with a count; the records underneath are unchanged and still in `obligations`. */
  const QUEUED = {
    MATCH_REVIEWER: (n) => n === 1 ? '1 review is not matched to a customer yet'
                                   : n + ' reviews are not matched to a customer yet'
  };
  const queued = new Map();
  const spentDays = await spentP;
  /* Whose truck a capacity concern is about (operator-dead-ends-1): one read, only when such a card exists. */
  const truckDriverOf = new Map();
  const concernTrucks = [...new Set(obligations.filter((o) => o.type === 'TRUCK_CAPACITY_CONCERN')
    .map((o) => o.entity_id).filter(Boolean))];
  if (concernTrucks.length) {
    try {
      const { results: trows = [] } = await db.prepare(
        `SELECT id, driver_id FROM trucks WHERE id IN (${concernTrucks.map(() => '?').join(',')})`
      ).bind(...concernTrucks).all();
      for (const tr of trows) if (tr.driver_id) truckDriverOf.set(tr.id, tr.driver_id);
    } catch { /* a card with no driver keeps the list of drivers and trucks */ }
  }
  /* A NEW ORDER FOR A FINISHED DAY (money-texts-1): the card's button opens the order to pick a new day, never the plan. */
  const finishedOrderOf = new Map();
  const finishedDays = [...new Set(obligations.filter((o) => o.type === 'ROUTE_REPAIR_NEEDS_APPROVAL' &&
    /^New order for a finished day/.test(String(o.summary || ''))).map((o) => o.entity_id).filter(Boolean))];
  if (finishedDays.length) {
    try {
      const { results: fr = [] } = await db.prepare(
        `SELECT delivery_date, trigger_ref FROM repair_attempts
          WHERE trigger_kind = 'ORDER_ADDED' AND verdict = 'NEEDS_APPROVAL'
            AND delivery_date IN (${finishedDays.map(() => '?').join(',')}) ORDER BY started_at DESC`
      ).bind(...finishedDays).all();
      for (const r of fr) if (r.trigger_ref && !finishedOrderOf.has(r.delivery_date)) finishedOrderOf.set(r.delivery_date, r.trigger_ref);
    } catch { /* the card still says what to do; the button falls back to the day */ }
  }
  for (const o of obligations) {
    if (RENDERED_ELSEWHERE.has(o.type)) continue;
    if (spentDays.size && spentDays.has(preRunDay(o))) continue;
    if (QUEUED[o.type]) {
      const q = queued.get(o.type) || { n: 0, first: o, urgency: o.urgency };
      q.n++;
      queued.set(o.type, q);
      continue;
    }
    add(URGENCY_TO_SEVERITY[o.urgency] || 'WARN', 'OBLIGATION_' + o.type,
      dayWords(o.summary || o.type.replace(/_/g, ' ')), o.detail || '',
      { obligation_id: o.id, obligation_type: o.type,
        entity_type: o.entity_type, entity_id: o.entity_id,
        /* WHERE THE CARD'S BUTTON GOES (operator-dead-ends-1). A route obligation's entity is the route's
           id and its day is only in the sentence, which dayWords has just turned into "Sat, Sep 26"; a
           truck obligation's entity is the truck, and the sheet the button opens is the driver's. */
        ...((o.type === 'APPROVE_ROUTE' || o.type === 'REAPPROVE')
          ? { route_date: ((/\b(\d{4}-\d{2}-\d{2})\b/.exec(String(o.summary || '')) || [])[1]) || null } : {}),
        ...(o.type === 'TRUCK_CAPACITY_CONCERN' ? { truck_driver_id: truckDriverOf.get(o.entity_id) || null } : {}),
        ...(finishedDays.includes(o.entity_id) && o.type === 'ROUTE_REPAIR_NEEDS_APPROVAL' &&
            /^New order for a finished day/.test(String(o.summary || ''))
          ? { finished_day: true, order_id: finishedOrderOf.get(o.entity_id) || null } : {}) });
  }
  /* A ZELLE TO CHECK IS ITS OWN CARD (pay-wood-1, owner 2026-10-25): "Confirm Zelle from <full name> $X — check Chase
     (highschool.firewood@gmail.com)", and after a day unconfirmed "it may have gone to the phone number", with the resend
     text ready to copy (signed by whoever is looking, never a hard-coded name). The obligation's words are the same
     helper's (zelle.mjs zelleCheck); this read adds the customer's greeting, phone and the text. */
  {
    const zIds = needs.filter((n) => n.obligation_type === 'VERIFY_PAYMENT' && n.entity_type === 'revenue_entry' && n.entity_id)
      .map((n) => String(n.entity_id));
    if (zIds.length) {
      try {
        const { results: zr = [] } = await db.prepare(
          `SELECT re.id, re.customer_name, re.amount_cents, re.created_at, re.occurred_date, re.order_id,
                  p.verified_amount_cents, o.customer_name AS order_name, o.title, o.phone
             FROM revenue_entries re
             LEFT JOIN payment_status p ON p.route_stop_id = re.route_stop_id
             LEFT JOIN orders o ON o.id = re.order_id
            WHERE re.id IN (${zIds.map(() => '?').join(',')}) AND UPPER(COALESCE(re.payment_method, '')) = 'ZELLE'`
        ).bind(...zIds).all();
        const byId = new Map(zr.map((r) => [String(r.id), r]));
        const nowMs = Date.now();
        for (const n of needs) {
          const r = n.obligation_type === 'VERIFY_PAYMENT' ? byId.get(String(n.entity_id)) : null;
          if (!r) continue;
          const name = r.order_name || r.customer_name;
          const sal = customerSalutation(name, { title: r.title });
          const at = Date.parse(r.created_at || (r.occurred_date + 'T12:00:00.000Z'));
          const z = zelleCheck({ name, cents: r.verified_amount_cents, amountCents: r.amount_cents,
            hours: Number.isFinite(at) ? (nowMs - at) / 3600000 : 0,
            greeting: sal && sal.ok ? sal.salutation : null, sender: senderPhrase(actor) });
          n.title = z.summary;
          n.detail = z.detail;
          if (z.late) n.severity = 'HARD';
          n.order_id = n.order_id || r.order_id || null;
          n.zelle = { late: z.late, customer_name: name || null, amount_text: z.amount_text, email: ZELLE_EMAIL,
            phone: r.phone || null, text: z.late ? z.text : null };
        }
      } catch { /* the plain payment card still draws */ }
    }
  }
  /* AWAITING PAYMENT FOR 24 HOURS (pay-later-1, owner 2026-11-07): the follow-up card for a customer paying later
     carries the customer's phone and the reminder text, signed by whoever is looking. One read, only when such a card
     is open. */
  {
    const pIds = needs.filter((n) => n.obligation_type === 'FOLLOW_UP_UNPAID' && n.entity_type === 'revenue_entry' && n.entity_id &&
      /^Awaiting payment: /.test(String(n.title || n.summary || ''))).map((n) => String(n.entity_id));
    if (pIds.length) {
      try {
        const { results: pr = [] } = await db.prepare(
          `SELECT re.id, re.amount_cents, re.received_cents, re.occurred_date, re.order_id, o.customer_name, o.title, o.phone,
                  ${payLinkAtSql('re.route_stop_id')} AS pay_link_at
             FROM revenue_entries re LEFT JOIN orders o ON o.id = re.order_id
            WHERE re.id IN (${pIds.map(() => '?').join(',')})`
        ).bind(...pIds).all();
        const byId = new Map(pr.map((r) => [String(r.id), r]));
        for (const n of needs) {
          const r = n.obligation_type === 'FOLLOW_UP_UNPAID' ? byId.get(String(n.entity_id)) : null;
          if (!r) continue;
          const sal = customerSalutation(r.customer_name, { title: r.title });
          const owed = Math.max(0, Number(r.amount_cents || 0) - Number(r.received_cents || 0));
          n.order_id = n.order_id || r.order_id || null;
          n.pay_later = { phone: r.phone || null, customer_name: r.customer_name || null, owed_cents: owed,
            link_sent_at: r.pay_link_at || null,
            text: sal && sal.ok ? unpaidFollowUpText({ greeting: sal.salutation, actor, owedCents: owed, deliveryDate: r.occurred_date, zelleFirst: true }) : null };
        }
      } catch { /* the plain follow-up card still draws */ }
    }
  }
  /* WHERE THE BUTTON GOES (today-focus-1). A route-approval card's entity is a route; its day is read
     from the route itself (the dead-ends pass above only had the date in the sentence, a fallback that
     stays when the route is gone). A truck concern's driver is already set above. */
  {
    const routeIds = needs.filter((n) => n.entity_type === 'route' && n.entity_id).map((n) => String(n.entity_id));
    try {
      if (routeIds.length) {
        const { results = [] } = await db.prepare(`SELECT id, route_date FROM routes WHERE id IN (${routeIds.map(() => '?').join(',')})`)
          .bind(...routeIds).all();
        const day = new Map(results.map((r) => [r.id, r.route_date]));
        for (const n of needs) if (n.entity_type === 'route' && day.has(String(n.entity_id))) n.route_date = day.get(String(n.entity_id));
      }
    } catch { /* a missing day leaves the button opening the routes screen as before */ }
    /* A DRIVER'S TRUCK NOTICE (owner-ux-test-1, joining driver-simplify-1 to today-focus-1). The
       entity is the driver ("<driver>") or the driver's day ("<driver>:<date>", see
       _lib/truck-notice.mjs), so the card opens THAT driver's truck, for that day. */
    /* AN INTAKE CHECK OPENS ITS ORDER (intake-hardening-1): the card names what the customer asked for, and the
       fix (a date, a package line) is the ordinary order edit. */
    for (const n of needs) {
      if (n.obligation_type === 'ORDER_INTAKE_CHECK' && n.entity_type === 'order' && n.entity_id) n.order_id = n.entity_id;
    }
    /* AN ADDRESS THAT NEEDS A LOOK (address-truth-1): the card carries what was typed and the suggested address, so
       USE THIS / KEEP AS TYPED answer it in one tap. */
    for (const n of needs.filter((x) => x.obligation_type === 'ADDRESS_CHECK' && x.entity_id)) {
      try {
        const o = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(n.entity_id).first();
        const t = o ? addressTruthOf(o) : null;
        if (!t) continue;
        n.order_id = o.id;
        n.address_check = { status: t.status, typed: t.typed, suggested: t.suggested, says: t.says,
          reasons: (t.reasons || []).map((r) => r.code) };
      } catch { /* the card still draws, with the order action */ }
    }
    for (const n of needs) {
      if (n.obligation_type !== 'DRIVER_TRUCK_CHANGE' && n.obligation_type !== 'DRIVER_NEEDS_TRUCK') continue;
      const [drv, day] = String(n.entity_id || '').split(':');
      if (drv) n.truck_driver_id = drv;
      if (day) n.for_date = day;
    }
  }
  for (const [type, q] of queued) {
    if (q.n === 1) {
      const o = q.first;
      add(URGENCY_TO_SEVERITY[o.urgency] || 'WARN', 'OBLIGATION_' + o.type,
        o.summary || o.type.replace(/_/g, ' '), o.detail || '',
        { obligation_id: o.id, obligation_type: o.type, entity_type: o.entity_type, entity_id: o.entity_id });
      continue;
    }
    add(URGENCY_TO_SEVERITY[q.urgency] || 'INFO', 'OBLIGATION_' + type, QUEUED[type](q.n),
      'One queue for all of them. Nothing is lost: each one is still its own record.',
      { obligation_type: type, queue_count: q.n, queued: true });
  }

  /* A STAFFING ANSWER IS NEVER SHOWN AS CURRENT WHEN IT IS NOT (CR1). If the day's orders,
     drivers or trucks changed since the card was worked out, it says so; the refresh started
     below brings it current within seconds. Hashes only — nothing is solved here. */
  /* LONG-DISTANCE CARD PHASE (delivery-fee-economics-1): TEXT (the fee text is not sent), WAITING (it
     was sent and the customer has not answered), CLOSED (said no or never answered), ADDRESS (could
     not be measured). The card draws its one button from this; the fee itself is the policy's. */
  for (const n of needs.filter((x) => x.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && x.entity_id)) {
    try {
      const r = await db.prepare(
        `SELECT o.distance_state AS st, o.customer_name,
                (SELECT f.outcome FROM delivery_fee_quotes f WHERE f.order_id = o.id AND f.distance_quote_id =
                   (SELECT d.id FROM order_distance_quotes d WHERE d.order_id = o.id ORDER BY d.quote_version DESC LIMIT 1)
                  ORDER BY f.quoted_at DESC, f.rowid DESC LIMIT 1) AS last_outcome,
                (SELECT COUNT(*) FROM delivery_fee_quotes f WHERE f.order_id = o.id AND f.distance_quote_id =
                   (SELECT d.id FROM order_distance_quotes d WHERE d.order_id = o.id ORDER BY d.quote_version DESC LIMIT 1)) AS n
           FROM orders o WHERE o.id = ?`).bind(n.entity_id).first();
      if (!r) continue;
      n.fee_phase = r.st === 'NEEDS_REVIEW' ? 'ADDRESS'
        : !r.n ? 'TEXT' : (r.last_outcome ? 'CLOSED' : 'WAITING');
      n.fee_first_name = properFirstName(r.customer_name);
    } catch { /* the card still draws, with the text action */ }
  }

  /* AN ORDER WITH NO PACKAGE (intake-no-package-1): the card carries the ready text, built for whoever is
     signed in (the sender line comes from sender-identity.mjs), the customer's number, and whether their own
     note suggests Fill My Space. Nothing is set from any of it. */
  for (const n of needs.filter((x) => x.obligation_type === 'NO_PACKAGE' && x.entity_id)) {
    try {
      const o = await db.prepare(`SELECT * FROM orders WHERE id = ?`).bind(n.entity_id).first();
      if (!o) continue;
      const digits = String(o.phone || '').replace(/\D/g, '');
      n.order_id = o.id;
      n.customer_first_name = properFirstName(o.customer_name);
      n.phone = o.phone || null;
      n.phone_ok = digits.length >= 10;
      n.fill_hint = hasNoPackage(o) && fillHint(o);
      n.body_text = n.phone_ok ? noPackageText(o, actor) : null;
      /* ASKED (the waiting box, 5.0H.120.8): the question went out, by TEXT / COPY here or outside the app. The card says so, dates it, and
         follows the waiting box's rule for the next nudge (about 2 days, sooner near the day, at most 2, then CALL THEM). */
      const askedRow = await db.prepare(`SELECT occurred_at, actor_id, channel FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
        .bind(o.id, NO_PACKAGE_ASKED).first();
      if (askedRow) {
        const clock = testControlsEnabled(context.env) && Number(new URL(context.request.url).searchParams.get('now_ms')) > 1e12
          ? Number(new URL(context.request.url).searchParams.get('now_ms')) : Date.now();
        const { results: nudges = [] } = await db.prepare(`SELECT occurred_at FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT' AND occurred_at >= ? ORDER BY occurred_at`)
          .bind(o.id, NUDGE_TYPE.PACKAGE, askedRow.occurred_at).all();
        const sched = nudgeSchedule({ askedAt: askedRow.occurred_at, targetDate: o.planned_date || o.requested_date || null, nudges: nudges.map((x) => x.occurred_at), now: clock });
        n.asked = {
          at: askedRow.occurred_at, by: askedRow.actor_id || null, outside: askedRow.channel === 'OUTSIDE', ago: agoWords(askedRow.occurred_at, clock),
          follow_up: { state: sched.state, due_at: sched.due_at, nudges_sent: sched.nudges_sent,
            draft: sched.state === 'DUE' && n.phone_ok ? nudgeText({ kind: 'PACKAGE', order: o, actor, targetDate: o.planned_date || o.requested_date || null }) : null,
            words: sched.state === 'CALL_THEM' ? 'Followed up twice. Call them.' : (sched.state === 'NOT_YET' ? 'Follow-up ' + inWords(sched.due_at, clock) : '') }
        };
      }
      n.recommended_action = n.body_text ? null
        : (n.phone_ok ? 'Add their name to the order, then the text is ready.' : 'No usable phone number. Add one to the order, or call.');
    } catch { /* the card still draws, with the order action */ }
  }

  if (needs.some((n) => n.obligation_type === 'DAY_STAFFING')) {
    const stale = await staleP;
    for (const n of needs) {
      if (n.obligation_type === 'DAY_STAFFING' && stale.has(n.entity_id)) {
        n.staffing_updating = true;
        n.detail = 'STAFFING UPDATING — something changed since this was worked out. ' + (n.detail || '');
      }
    }
  }

  /* ---- customer messages owed ----

     Not scoped to the date being viewed. The owner's point was exactly this:
     a message he owes a customer must be visible from the front screen, not
     found by navigating to the right day. Acknowledgments are due regardless of
     when the delivery is; day-before updates are due the day before, which is
     "tomorrow" relative to now rather than to whatever date is on screen. */
  const messagesDue = await messagesDueP;

  /* ONE TASK, NOT TWO (operator-release-b-3, owner 2026-10-12). A far order whose confirmation is still unsent gets its
     fee in that confirmation, so the separate "Text X the long-distance fee" card is folded into the confirmation card
     below: no second card. It comes back by itself if the confirmation is sent without the fee. */
  {
    const folded = new Set(messagesDue.filter((m) => m.kind === 'ACKNOWLEDGMENT' && m.ack_fee && m.ack_fee.kind === 'FEE')
      .map((m) => m.order_id));
    if (folded.size) {
      for (let i = needs.length - 1; i >= 0; i--) {
        const n = needs[i];
        if (n.obligation_type === 'LONG_DISTANCE_PRICE_REQUIRED' && n.fee_phase === 'TEXT' && folded.has(n.entity_id)) needs.splice(i, 1);
      }
    }
  }

  /* THE DAY-AFTER CHECK-IN (5.0H.64). Same screen, same shape, because it is
     the same job: a text Bray owes a customer. It is WARN rather than HARD —
     nobody is waiting on it to work, and a delivery that went well should not
     shout at the owner from the same rank as an unacknowledged order. */
  /* THE DAY AFTER IS ONE SYSTEM (day-after-1). Its card, DAY-AFTER TEXTS, comes from the obligation list above
     (customer-follow-up.mjs is the only definition of what is due); there is no second per-stop list here. */

  for (const m of messagesDue) {
    add(m.due_status === 'OVERDUE' ? 'CRITICAL' : 'HARD',
      m.kind === 'ACKNOWLEDGMENT' ? 'CUSTOMER_MESSAGE_ACK'
        : (m.kind === 'DAY_BEFORE_UPDATE' ? 'CUSTOMER_MESSAGE_UPDATE'
                                          : 'CUSTOMER_MESSAGE_DAY_BEFORE'),
      (m.kind === 'ACKNOWLEDGMENT'
        ? 'ACKNOWLEDGE ORDER — ' + m.customer_first_name
        /* 5.0H.67 — a correction reads differently from a first message, because
           the customer already holds one that is now wrong. */
        : (m.kind === 'DAY_BEFORE_UPDATE'
          ? 'TELL ' + String(m.customer_first_name || '').toUpperCase() +
            ' THEIR DELIVERY CHANGED'
          : 'TOMORROW\u2019S DELIVERY — ' + m.customer_first_name +
            (m.driver_first_name ? ' with ' + m.driver_first_name : ''))),
      /* Only OVERDUE is worth a word; DUE NOW on every routine new order made a
         normal morning read like an incident (design critique, 5.0H.49C). */
      [m.due_status === 'OVERDUE' ? 'OVERDUE' : null,
       m.delivery_date ? shortDate(m.delivery_date) : null,
       m.window || null,
       /* What this confirmation also does (owner 2026-10-12): tells them the long-distance fee, or asks for the address. */
       m.kind === 'ACKNOWLEDGMENT' && m.ack_fee && m.ack_fee.kind === 'FEE'
         ? 'WITH THE $' + (m.ack_fee.fee_cents % 100 === 0 ? m.ack_fee.fee_cents / 100 : (m.ack_fee.fee_cents / 100).toFixed(2)) + ' LONG-DISTANCE FEE'
         : (m.kind === 'ACKNOWLEDGMENT' && m.ack_fee && m.ack_fee.kind === 'ADDRESS' ? 'ASKS THEM TO CONFIRM THE ADDRESS' : null)
      ].filter(Boolean).join(' · '),
      {
        order_id: m.order_id,
        route_stop_id: m.route_stop_id || null,
        /* Carried so the tab badge can tell a delivery that is coming from one
           that came and went months ago — see the badge rule below. */
        delivery_date: m.delivery_date || null,
        message_type: m.type,
        message_kind: m.kind,
        due_status: m.due_status,
        recommended_action: m.recommended_action || null,
        too_late_to_send: !!m.too_late_to_send,
        /* The Friday message is about a driver at a time; both belong on the
           card so Harlan can see what he is about to promise without opening it. */
        driver_first_name: m.driver_first_name || null,
        range_start_min: m.range_start_min === undefined ? null : m.range_start_min,
        range_end_min: m.range_end_min === undefined ? null : m.range_end_min,
        needs_review: !!m.needs_review,
        change_summary: m.change_summary || null,
        ack_fee: m.ack_fee || null,
        suggested_text: m.suggested_text
      });
  }

  /* ---- TOMORROW'S CUSTOMER TIMES, WAITING ON THE ROUTE (5.0H.79F) ----

     THE DEFECT THIS CLOSES. Lyle opened the app on a Friday and saw no
     customer texts for Saturday. Nothing was wrong with the messages: a
     day-before text is created from an APPROVED route stop, tomorrow had no
     approved route, so no text existed — and nothing on this screen said so.
     Four customers owed a time today, and the evidence of that was an absence.

     A text that is due today must never silently disappear. So until the route
     is approved, the texts are counted here as WAITING, with the one thing that
     releases them. Once the route is approved they become the real day-before
     cards above and this card goes away — the two never count the same
     customer, because this only counts deliveries not yet on an approved route.

     Tomorrow is taken from NOW, exactly as customerMessagesDue() does, so this
     card and the messages it stands in for always mean the same Saturday. */
  try {
    const waitingRow = await waitingP;
    const waiting = Number((waitingRow && waitingRow.n) || 0);
    if (waiting > 0) {
      add('HARD', 'CUSTOMER_TIMES_WAITING',
        waiting + (waiting === 1 ? ' CUSTOMER TIME' : ' CUSTOMER TIMES') +
          ' WAITING ON TOMORROW\u2019S ROUTE',
        'Each customer gets a general time today, but only once tomorrow\u2019s route is ' +
          'approved. Approving does not text anyone.',
        { delivery_date: tmr, count: waiting,
          recommended_action: 'Open tomorrow, check the order of stops, and approve the route.' });
    }
  } catch { /* a count that cannot be read must never take TODAY down */ }

  /* ---- routes for the day: approval, pairing, availability ---- */
  const { results: routes = [] } = await routesP;
  const { works: routeWork = [], lasts: routeLasts = [] } = await workP;

  /* WHAT EACH DRIVER IS DOING, read once and reused. The cards below are
     assembled into the response further down this file, so anything raised
     AFTER that point never reaches Harlan's screen — which is exactly what
     happened to the first version of the closeout card. */
  const workByRoute = new Map();

  const rideAlongSaid = new Set();
  for (const [ri, r] of routes.entries()) {
    /* A DRIVER WHO HAS NOT CLOSED THE DAY (5.0H.66) — and only once that has
       stopped being normal.

       HARLAN DOES NOT GET A CLOSEOUT DASHBOARD. A driver who finished the last
       stop nine minutes ago is driving back, which is exactly what should be
       happening, and putting that on TODAY would turn an ordinary Saturday
       evening into a screen he has to watch. The card appears when the silence
       has lasted long enough to mean something: the phone went in a pocket, the
       app was never reopened, and HSF's cash and shirt are still out.

       GRACE IS MEASURED FROM THE LAST DELIVERY, because the drive back is what
       the grace is for. */
    const work = routeWork[ri];
    workByRoute.set(r.id, work);
    if (work.state === 'DELIVERIES_DONE_CLOSEOUT_OPEN') {
      const last = routeLasts[ri];
      const lastAt = last && last.at ? Date.parse(last.at) : NaN;
      const minutesOpen = Number.isFinite(lastAt)
        ? Math.floor((Date.now() - lastAt) / 60000) : null;
      if (minutesOpen !== null && minutesOpen >= CLOSEOUT_GRACE_MINUTES) {
        const words = saysAboutOpenCloseout({
          driverFirstName: String(r.driver_name || '').split(' ')[0],
          stopsSettled: work.stops_settled, minutesOpen
        });
        add('WARN', 'DRIVER_CLOSEOUT_OPEN', words.headline, words.detail, {
          driver_id: r.driver_id, driver_name: r.driver_name, route_id: r.id,
          minutes_open: minutesOpen,
          /* The day the card is about, and the number to text (operator-dead-ends-1): the card's advice
             is a text to him, and the button opens his day. The roster's own phone field, or null. */
          route_date: r.route_date, driver_phone: r.driver_phone || null,
          /* THE EXACT TEXT, BUILT FROM FACTS. Harlan should never have to read a
             log to work out what to say to somebody. */
          recommended_action: words.action
        });
      }
    }

    /* THE MOST COMMON THING THAT GOES WRONG ON A SATURDAY (5.0H.42A).

       A driver saying no at eight in the morning is the ordinary failure, and
       until now it was silent. The availability answer changed, the route kept
       his name on it, and TODAY said nothing — so the first Harlan heard of it
       was a customer ringing to ask where the wood was.

       Everything needed to raise it was already in the database. The only
       reason it was missed is that the existing availability check asks whether
       ANYBODY accepted the day, which is a different and much rarer question:
       losing one driver out of three never triggered it.

       Raised only while there is still work to lose. A driver who dropped out
       after finishing every stop is a fact, not a problem. */
    const said = String(r.availability || '').toUpperCase();
    if (said === 'NO' && Number(r.open_stops) > 0) {
      const money = '$' + (Number(r.open_cents || 0) / 100).toFixed(2);
      add('CRITICAL', 'DRIVER_DROPPED_OUT',
        (r.driver_name || 'A driver') + ' is no longer driving today',
        Number(r.open_stops) + ' customer(s) still to deliver, ' + money +
        ' — they are on a route nobody is driving',
        { route_id: r.id, driver_id: r.driver_id, route_date: date, open_stops: Number(r.open_stops),
          open_cents: Number(r.open_cents || 0),
          recommended_action: 'Open the day and move these customers to another driver' });
    }

    /* Route approval is an obligation now — raised above — so it is not
       duplicated here. */
    if (!r.devices) {
      add('HARD', 'DRIVER_NOT_PAIRED', 'Driver has no paired phone',
        (r.driver_name || 'Unassigned') + ' cannot receive this route', { route_id: r.id, driver_id: r.driver_id, route_date: date });
    }
    /* FIRST ROUTES: RIDE-ALONG WITH LYLE (owner 2026-10-17). Training never blocks a route; a driver
       who has never finished a delivery before this day is said once, for Lyle (task-ownership:
       OPERATIONS), so he knows to ride along. It goes away by itself after the driver's first day. */
    /* Only while that day still has work for him (release-c-1): a past first day with every stop delivered is
       not a ride-along anybody can still go on, and the card stayed up on it for good (lifecycle, once the card
       stopped being cut by the forty-card cap). The plan's marker is unchanged. */
    if (r.driver_id && Number(r.prior_completed || 0) === 0 && Number(r.open_stops) > 0 && !rideAlongSaid.has(r.driver_id)) {
      rideAlongSaid.add(r.driver_id);
      add('WARN', 'DRIVER_FIRST_ROUTES', RIDE_ALONG_WORDS,
        (r.driver_name || 'This driver') + ' has not delivered for HSF before this day. Lyle rides along on his first routes.',
        { route_id: r.id, driver_id: r.driver_id, route_date: date, driver_phone: r.driver_phone || null,
          recommended_action: 'Ride along with ' + String(r.driver_name || 'him').split(' ')[0] + '.' });
    }
  }

  /* LATE TO THE BARN (on-time-1). ONE card per driver: who, how late, the customers it puts at risk and their update
     texts (Lyle sends them; HSF sends nothing). It stands in for the not-left card on the same route, which would say the
     same driver is not out yet, and carries that card's key so a not-left push still lands on it. */
  const lateBarnRoutes = new Set();
  for (const w of (await lateBarnP) || []) {
    const words = lateBarnCardWords(w);
    lateBarnRoutes.add(w.route_id);
    add(w.state === 'NO_CHECK_IN' && w.minutes_late >= 45 ? 'CRITICAL' : 'HARD', 'DRIVER_LATE_TO_BARN', words.headline, words.detail,
      { route_id: w.route_id, driver_id: w.driver_id, route_date: w.route_date, driver_phone: w.driver_phone,
        minutes_late: w.minutes_late, late_barn: w, recommended_action: words.action });
  }
  /* STALLED BETWEEN STOPS (live-dispatch-1, ON_TIME_ROOT_CAUSE 11/7 fix #1): Sawyer's 2 h 25 min and Bowman's ~2 h were
     silent. One card per driver, a one-tap check-in text and a call. */
  for (const w of ((await progressP) || {}).stalled || []) {
    const words = stalledCardWords(w);
    add(w.level, 'DRIVER_STALLED', words.headline, words.detail,
      { route_id: w.route_id, driver_id: w.driver_id, route_date: date, driver_phone: w.driver_phone, minutes: w.minutes,
        stalled: w, recommended_action: words.action });
  }
  /* NOT LEFT THE BARN (notify-lyle-1, OWNER_LIGHT_AUTOMATION_SPEC "Route not started"). Twenty
     minutes after the planned leave time with no departure recorded, Lyle hears about it; at
     forty-five it is a no-show and it goes above the list. "As far as HSF knows": a driver can
     leave without a signal, so the card asks for a call, never a verdict. */
  for (const ns of (await notStartedP) || []) {
    if (lateBarnRoutes.has(ns.route_id)) continue;
    const first = String(ns.driver_name || 'the driver').split(' ')[0];
    add(ns.level === 'NO_SHOW' ? 'CRITICAL' : 'HARD', 'ROUTE_NOT_STARTED',
      (ns.driver_name || 'A driver') + ' has not left the barn',
      'Planned to leave at ' + ns.planned_leave_words + ', ' + ns.minutes_late + ' minutes ago, and the phone has ' +
        'not recorded leaving. ' + ns.open_stops + (ns.open_stops === 1 ? ' delivery is' : ' deliveries are') + ' waiting.',
      { route_id: ns.route_id, driver_id: ns.driver_id, route_date: ns.route_date, minutes_late: ns.minutes_late,
        late_level: ns.level, open_stops: ns.open_stops,
        recommended_action: 'Call ' + first + '. If they cannot go, open the day and move the deliveries.' });
  }

  /* NOT ON ALWAYS, LOCATION OFF, NOT PRECISE, OR SHARING TURNED OFF (release-c location, owner 2026-10-16).
     Only what a phone actually reported (location-permission.mjs): a phone that never said, or said it does
     not know, raises nothing here. The route in progress is HARD; tomorrow's is a warning the night before,
     while there is time to fix it. One action: call him. The words to tell him are on the card. */
  for (const p of (await locationP.catch(() => [])) || []) {
    add(p.severe ? 'CRITICAL' : (p.is_today ? 'HARD' : 'WARN'), 'DRIVER_LOCATION_NOT_ALWAYS', p.headline, p.detail,
      { driver_id: p.driver_id, route_id: p.route_id, route_date: p.route_date, for_date: p.route_date,
        driver_phone: p.driver_phone, location_problem: p.problem, location_problems: p.problems,
        location_phone: p.phone, recommended_action: p.tell,
        /* live-track-1: his route is going and HSF cannot see the truck. Red, first, and one tap to TEXT him the owner's
           words (HSF sends nothing; the card clears by itself when a position arrives or the phone says Always). */
        location_severe: !!p.severe, driver_first: p.driver_first || null, driver_text: p.driver_text || null });
  }

  /* WHEELBARROW AND STRAP NOT CONFIRMED (release-c gear, owner 2026-10-17: Bowman reached the barn with no
     wheelbarrow). On Lyle's AND Bray's TODAY (task-ownership SHARED_TYPES), one per driver per day, in the owner's
     words; ONE action, TEXT him (the words are prepared; HSF sends nothing). It clears by itself when his phone
     confirms the gear for that date (gear-check.mjs). Tomorrow's is a warning; the morning of, it is hard. */
  for (const g of (await gearP.catch(() => [])) || []) {
    add(g.is_today ? 'HARD' : 'WARN', 'DRIVER_GEAR_NOT_CONFIRMED', g.headline, g.detail,
      { driver_id: g.driver_id, route_id: g.route_id, route_date: g.route_date, for_date: g.route_date,
        driver_phone: g.driver_phone, driver_first: g.driver_first, gear_text: g.text });
  }

  /* TEXT THESE DRIVERS: THEIR ROUTE CHANGED (route-change-notice-1, owner 2026-11-01). One card per day, on Lyle's AND
     Bray's TODAY (task-ownership SHARED_TYPES), listing only drivers whose stops actually changed since the version
     their phone has, each with his text written and one TEXT button. It clears by itself when his phone fetches the
     change (route-change-notice.mjs). HSF sends nothing. Today's is hard; tomorrow's is a warning. */
  {
    const byDay = new Map();
    for (const c of (await routeChangeP.catch(() => [])) || []) {
      if (!byDay.has(c.route_date)) byDay.set(c.route_date, []);
      byDay.get(c.route_date).push(c);
    }
    for (const [day, list] of byDay) {
      const w = changeCardWords(list);
      add(day === changeToday ? 'HARD' : 'WARN', ROUTE_CHANGE_CARD, w.title, w.detail,
        { route_date: day, for_date: day, change_drivers: list,
          recommended_action: 'Text each driver. The card clears when his phone downloads the change.' });
    }
  }

  /* REORDER TEXTS DUE (ops-lane-1, owner 2026-10-05). One card, on Lyle's AND Bray's TODAY
     (task-ownership SHARED_TYPES), while any past customer is due and nobody has approved,
     skipped, held or sent it. Its button opens the reorder rows of the shared customer messages
     (customer-messaging-1, owner bug 2026-10-06: never ORDERS). Only on the business today: the
     queue is about now. Never contacts a customer. */
  if (date === bizToday) {
    /* At most today's batch (owner change 9): the number Customer messages shows before SHOW THE REST. */
    const dueN = await dueTodayP.catch(() => 0) || 0;
    if (dueN) {
      add('WARN', 'REORDERS_DUE', dueWords(dueN).replace(/^./, (c) => c.toUpperCase()),
        'Approve, skip or send them from Customer messages. Lyle and Bray both see this; ' +
          'whoever handles a customer first takes them off the list for both.',
        { reorders_due: dueN, open_screen: 'reorders',
          recommended_action: 'Open the reorder list. HSF sends nothing: copy an approved text and send it from your phone.' });
    }
  }

  /* A SENIOR'S DELIVERIES STILL OWED (senior-loads-1, owner 2026-11-02: "build in the app that Josh does have two
     more"). One card per Senior customer, Lyle's, only on the business today, while a delivery is still owed with no
     day or is not set up yet. A delivery with a day is on that day's plan and needs nothing here. The card goes when
     all three are delivered; after the hold date it says so. Never contacts a customer. */
  if (date === bizToday) {
    const seniors = await liveSeniors(db, { today: bizToday }).catch(() => []);
    /* loading-clarity-1: the SENIOR pile in pieces, read only for the Seniors that get a card. */
    await attachPieces(db, seniors.filter((f) => f.remaining_loads && (f.missing_loads || f.no_day_loads))).catch(() => null);
    for (const f of seniors) {
      if (!f.remaining_loads || !(f.missing_loads || f.no_day_loads)) continue;
      const w = balanceWords(f, salutationOf(f));
      add('INFO', 'SENIOR_LOADS_LEFT', w.title, w.detail, {
        senior_order_id: f.senior_order_id, remaining_loads: f.remaining_loads, delivered_loads: f.delivered_loads,
        hold_through: f.hold_through,
        order_id: f.missing_loads ? f.senior_order_id : f.next_unscheduled_order_id,
        card_action: f.missing_loads ? 'senior-setup' : 'order-edit',
        card_action_label: f.missing_loads ? 'SET UP DELIVERIES' : 'SCHEDULE NEXT',
        recommended_action: f.missing_loads ? 'Set up the rest of this Senior so the app tracks it.'
          : 'Open the next delivery and pick its day when the customer asks.' });
    }
    /* WHAT IS LEFT OF A SENIOR (senior-remaining-1, owner 2026-11-03): 24 hours after a Senior delivery (inside the
       sending hours), Lyle texts them what is left and that it is held through the season. One card per text due now;
       the words, COPY, I SENT IT and SEND WITH QUO are on its Customer messages row. */
    const left = await seniorRemainingTexts(db, { seniors }).catch(() => []);
    for (const t of left) {
      const who = t.greeting || salutationOf(t);
      add('INFO', 'SENIOR_REMAINING_TEXT', 'Text ' + who + ' what is left of the Senior',
        'Delivery done ' + (t.delivered_date === bizToday ? 'today' : t.delivered_date) + '. ' +
          (t.remaining_words ? 'Left: ' + t.remaining_words + ', held through the season.' : ''),
        { order_id: t.order_id, senior_order_id: t.senior_order_id, suggested_text: t.draft || null,
          remaining_je: t.remaining_je, due_at: t.due_at,
          card_action: 'msgq-open', card_action_label: 'OPEN THE TEXT', message_filter: 'SENIOR_REMAINING',
          recommended_action: 'Send the text, then tap I SENT IT (or SEND WITH QUO).' });
    }
  }

  /* ---- availability gap: work on the day with nobody who accepted ---- */
  if (routes.length) {
    const { results: accepted = [] } = await acceptedP;
    if (!Number(accepted[0] && accepted[0].n)) {
      add('HARD', 'AVAILABILITY_GAP', 'Nobody has accepted this day yet',
        'Send the availability message before planning', { route_date: date });
    }
  }

  /* ---- phones that paired themselves (owner decision, 2026-09-05) ----
   *
   * A driver picks their name and the phone is paired on the spot; nobody taps
   * APPROVE any more. The first version of this announced EVERY new phone here
   * as a HARD item for a day. That put "NEW PHONE - Conrad" on the one screen
   * whose job is to say "nothing needs you", for twenty-four hours, for every
   * phone the owner himself issued - and three release suites that assert a
   * normal Saturday asks Harlan for nothing caught it.
   *
   * A phone pairing itself is not something Harlan must act on. The drivers
   * list shows every phone beside its driver with a Revoke button; that is
   * where SIGHT lives. TODAY speaks only for the shape that genuinely needs a
   * person: one name, two active phones - which is what somebody borrowing a
   * name looks like. Revoking is one tap, right here. */
  const { results: doubled = [] } = await doubledP;
  for (const v of doubled) {
    const ago = Math.max(0, Math.round((Date.now() - new Date(v.created_at).getTime()) / 60000));
    add('HARD', 'DRIVER_HAS_TWO_PHONES',
      'TWO PHONES ARE PAIRED AS ' + String(v.display_name || '').toUpperCase(),
      (v.label || 'a phone') + ' paired ' + ago + ' min ago and an older one is still active. ' +
      'If that is not ' + v.display_name + ' on both, revoke one here.',
      { device_id: v.id, driver_id: v.driver_id });
  }

  const { results: pendingDriver = [] } = await pendingDriverP;
  for (const r of pendingDriver) {
    const ago = Math.max(0, Math.round((Date.now() - new Date(r.created_at).getTime()) / 60000));
    add('HARD', 'DRIVER_PHONE_NEEDS_APPROVAL',
      'NEW DRIVER PHONE: approve ' + (r.display_name || 'this driver') + '?',
      (r.device_label || 'phone') + ' · asked ' + ago + ' min ago' +
        (Number(r.paired) > 0 ? ' · ' + (r.display_name || 'this driver') + ' already has a phone paired' : '') +
        '. It sees nothing until you approve it.',
      { request_id: r.id, kind: 'DRIVER', driver_id: r.driver_id });
  }

  const { results: pendingOperator = [] } = await pendingOperatorP;
  const OP_LABEL = { BRAY: 'Bray Holcomb', OPERATOR: 'Lyle Ashcroft' };
  for (const r of pendingOperator) {
    add('HARD', 'OPERATOR_PHONE_NEEDS_APPROVAL',
      'NEW OPERATOR PHONE — approve ' + (OP_LABEL[r.identity] || r.identity) + '?',
      (r.device_label || 'phone') + ' · asked ' +
        Math.max(0, Math.round((Date.now() - new Date(r.created_at).getTime()) / 60000)) + ' min ago',
      { request_id: r.id, kind: 'OPERATOR' });
  }

  /* ---- open problems the drivers actually reported ----
   *
   * EVERY CARD SAYS WHAT IS WRONG AND WHAT TO DO (P1, 2026-09-20). This used to render
   * `type.replace(/_/g, ' ')` as the headline and the driver's raw sentence as the body, which
   * produced "DRIVER ISSUE — Mike Dollingham — Was told not to" on the owner's Sunday morning: a
   * warning that named no problem, offered no action, and turned out to mean the customer had
   * told the driver not to bother asking for a review. See `_lib/exception-cards.mjs`.
   *
   * The context each description needs is fetched with the exception rather than looked up per
   * card: what the stop and order came to, whether the day is behind us, and what the driver
   * recorded about the review — because that last one is what separates "something went wrong"
   * from "he explained why he did not ask". */
  const { results: problems = [] } = await problemsP;

  /* A CARD IS A CLAIM ABOUT THE PRESENT. One that stopped being true — a route to re-approve for
     a day already delivered, a "problem" that was only ever an explanation — is closed here by
     evidence, so the owner never has to dismiss a problem that no longer exists. */
  const resolveNow = [];
  for (const p of problems) {
    let review = null;
    try { review = p.review_json ? JSON.parse(p.review_json) : null; } catch { review = null; }
    const card = describeException(p, {
      stop_status: p.stop_status, order_status: p.order_status,
      route_date: p.route_date, today: date,
      review_outcome: review && review.outcome
    });
    if (card.resolved_now) {
      resolveNow.push({ id: p.id, why: card.resolve_because || 'NO_LONGER_TRUE' });
      continue;
    }
    add(card.severity === 'CRITICAL' ? 'CRITICAL' : 'WARN', 'PROBLEM_' + p.type,
      card.title, card.what,
      { exception_id: p.id, order_id: p.order_id || null,
        /* The day of the route the problem is on, for the card's own button (operator-dead-ends-1). */
        route_date: p.route_date || null,
        why_it_matters: card.evidence, blocks_delivery: card.blocks,
        recommended_action: card.action_label,
        card_action: card.action, card_action_label: card.action_label,
        ...(card.facts ? { facts: card.facts } : {}) });
  }
  if (resolveNow.length) {
    try {
      await db.batch(resolveNow.map((r) => db.prepare(
        `UPDATE exceptions SET resolved = 1, resolved_at = ?, resolved_by = 'SYSTEM',
                resolution_note = ? WHERE id = ? AND resolved = 0`
      ).bind(new Date().toISOString(), 'Resolved automatically: ' + r.why, r.id)));
    } catch { /* A card that fails to close must never take the screen down with it. */ }
  }

  /* ---- money that needs a human ---- */
  const moneyRows = await moneyRowsP;

  for (const { row, std } of moneyRows) {
    let snap = {};
    try { snap = row.operational_snapshot_json ? JSON.parse(row.operational_snapshot_json) : {}; } catch { snap = {}; }
    /* MIXED ORDERS PRICE FROM THEIR LINES (5.0H.13, Codex finding).

       This priced from `orders.package`, which for a mixed order is the literal
       string 'MIXED' — so a Sophomore + Junior delivery showed the Operator a
       money figure derived from a package that does not exist. The frozen
       snapshot carries the exact lines; they are the amount. */
    /* THE ONE AUTHORITY, READ (5.0H.21, Part 2).

       TODAY's alerts told the Operator what a customer owed by re-pricing the
       snapshot's lines. A door-side correction never reached it, so the alert
       chased the pre-correction figure. */
    /* CR1: the same rule the review and the money screen use. The copy that
       lived here read `priceItems(...).totalCents`, a field that does not exist,
       so a completed MIXED order showed a blank amount and a false mismatch. */
    /* B3: an owner correction outranks the frozen figure, as on MONEY. */
    const due = row.adjusted_cents !== null && row.adjusted_cents !== undefined
      ? Number(row.adjusted_cents) : expectedStopCents(row, snap, std).expected;
    const method = String(row.method || '').toUpperCase();
    const verified = row.verified_amount_cents;

    /* A $0 delivery (a COMPLIMENTARY make-good, or an amount corrected to 0) owes nothing: no payment row is not
       "unpaid" (production 2026-10-22: CRITICAL "Unpaid delivery · 0.00"). An unknown amount still asks. */
    const owesNothing = due !== null && due !== undefined && Number(due) <= 0;
    if (method === 'UNPAID' && row.pay_later_at && !owesNothing) {
      /* PAYING LATER (pay-later-1, owner 2026-11-07): not an unpaid-at-the-door alarm. Awaiting payment, with the time the
         driver texted the pay link and the amount; still owed until a person records the money. */
      add('INFO', 'MONEY_AWAITING', awaitingWords({ linkSentAt: row.pay_link_at }),
        row.customer_name + ' · ' + dollarStringFromCents(due), { route_stop_id: row.route_stop_id, pay_link_sent_at: row.pay_link_at || null,
          amount_cents: due });
    } else if ((!method || method === 'UNPAID') && !owesNothing) {
      add('CRITICAL', 'MONEY_UNPAID', 'Unpaid delivery',
        row.customer_name + ' · ' + dollarStringFromCents(due), { route_stop_id: row.route_stop_id });
    } else if (verified !== null && verified !== undefined && verified !== due) {
      add('CRITICAL', 'MONEY_MISMATCH',
        due ? 'Payment does not match what is due' : 'Money taken in against an unknown amount',
        row.customer_name + ' · verified ' + dollarStringFromCents(verified) +
          ' vs due ' + dollarStringFromCents(due), { route_stop_id: row.route_stop_id });
    }
  }

  /* ---- wood the owner said he would bring (5.0H.49, Part 21) ----

     THE TODAY DOCTRINE, APPLIED. A normal barn reload is not Harlan's work: the
     driver drives back, loads, and leaves, and nothing about it needs a person.
     But when Harlan chooses to bring the wood out to a driver instead, he has
     taken on a real obligation with a real time attached — a truck will be
     standing at a street corner at 11:35 whether or not the wood is.

     So it counts, and it counts ONCE per load. Not one card per customer after
     it, not a reminder that re-appears every time the plan is recomputed. */
  {
    const { results: bringing = [] } = await bringingP;

    for (const b of bringing) {
      /* The time comes from the plan when there is one, and is simply absent
         when there is not. A made-up hour on an obligation is worse than none:
         it is the one number the owner would actually plan his morning around. */
      const when = Number.isFinite(b.ready_by_minutes)
        ? ' by ' + fmtClock(b.ready_by_minutes) : '';
      add('HARD', 'BRING_LOAD',
        'BRING LOAD ' + b.load_index + ' TO ' + String(b.place || '').toUpperCase(),
        (b.driver_name || 'The driver') + ' arrives ' + shortDate(b.delivery_date) + (when || '') + '.',
        { delivery_date: b.delivery_date, load_index: b.load_index });
    }
  }

  /* ---- the standing daily reminder, while texts are still read by hand ----

     Stateful on purpose: a reminder that looks identical whether or not you
     have done it is a reminder people stop reading. This one knows when it was
     last ticked and resets with the calendar day. It does not pretend to read
     anyone's messages. */
  const checked = await checkedP;
  let lastChecked = null;
  try { lastChecked = checked && checked.value_json ? JSON.parse(checked.value_json) : null; } catch { lastChecked = null; }
  /* `at` is a stored INSTANT, so slicing its ISO string gives the UTC date.
     After 8 PM Eastern that is tomorrow, and a card checked ten seconds ago
     reported itself as never checked today. Ask Georgia what day the instant
     falls on, the same way `date` was derived. */
  const checkedToday = !!(lastChecked && businessDate(lastChecked.at) === date);

  /* REPLIES COME IN THROUGH QUO (quo-send-1). Once Quo sends and its replies arrive here, the hand-check reminder is
     replaced by the replies themselves: "N new replies", or a quiet line that there are none. Until then, as before. */
  const quo = await quoP;
  if (quo.undelivered) {
    add('WARN', 'QUO_UNDELIVERED', quo.undelivered === 1 ? '1 TEXT DID NOT ARRIVE' : quo.undelivered + ' TEXTS DID NOT ARRIVE',
      'Quo could not deliver ' + (quo.undelivered === 1 ? 'it' : 'them') + '. Send again, or call.', { undelivered: quo.undelivered });
  }
  if (quo.st.connected && quo.st.replies) {
    add(quo.unread ? 'WARN' : 'INFO', 'QUO_REPLIES', quo.unread ? (quo.unread === 1 ? '1 NEW REPLY' : quo.unread + ' NEW REPLIES') : 'NO NEW REPLIES',
      quo.unread ? 'Texts to ' + (quo.st.from_words || 'the HSF number') + ' that nobody has read yet.'
        : 'Replies to ' + (quo.st.from_words || 'the HSF number') + ' show up here as they arrive.', { unread: quo.unread });
  } else
  add(checkedToday ? 'INFO' : 'INFO', 'CHECK_TEXTS', 'CHECK CUSTOMER TEXTS',
    checkedToday
      /* Georgia's clock: toLocaleTimeString() on a Worker is UTC ("1:30:00 AM" for 9:30 PM; ops-integrity-1). */
      ? 'Checked today at ' + businessClock(lastChecked.at) + ' by ' + (lastChecked.by || 'someone') + '.'
      : 'Orders and replies still arrive by text and are not pulled in automatically.',
    { checked_today: checkedToday, last_checked_at: lastChecked ? lastChecked.at : null });

  /* A CUSTOMER ARRIVED AT AND NEVER FINISHED (5.0H.59, Phase 1).

     The day's only question used to be "how does the projection compare to the
     plan", so a driver who delivered to two customers and wrote down neither
     read as "Running behind — 320 minutes". That number sends the owner to ask
     why somebody is slow. The true sentence is that two deliveries were made,
     neither was recorded, and nobody has billed for them. */
  const openStops = await openStopsP;
  for (const u of openStops.filter(needsAPerson)) {
    const words = saysAbout(u);
    /* HOW LOUD, DECIDED BY WHAT IS ACTUALLY UNKNOWN (5.0H.61).

       A stop whose delivery and payment are both recorded and which simply was
       not closed out is a tidying job, not an emergency — and shouting about it
       in the same voice as a customer nobody can account for is how a list
       stops being read. An unanswered delivery is still HARD. */
    const tidy = u.outcome === 'PAYMENT_RECORDED_CLOSEOUT_OPEN';
    /* ...EXCEPT THAT IT HOLDS A DAY OPEN (driver-close-1): a stop the office can finish on the driver's word is a card
       with its button, in the list, not information behind "Recent changes". */
    const severity = u.office_complete_ok ? 'WARN' : tidy ? 'INFO'
      : (u.state === 'DAY_ENDED' || u.state === 'LEFT_OPEN' ? 'HARD' : 'WARN');
    add(severity,
      'STOP_LEFT_UNFINISHED', words.headline, u.office_complete_ok ? dayWords(words.detail) : words.detail, {
        order_id: u.order_id, driver_id: u.driver_id, stop_id: u.stop_id,
        /* The day the stop is on: the viewed day's are never cut off TODAY (see THE DAY'S OWN UNFINISHED CUSTOMERS). */
        route_date: u.route_date || null,
        recommended_action: words.action,
        unfinished_state: u.state,
        /* What is known about the wood and the money, separately, and never
           inferred one from the other. */
        outcome: u.outcome,
        outcome_action: u.outcome_action,
        delivery_recorded: u.delivery_recorded,
        payment_event_recorded: u.payment_event_recorded,
        moved_on_reason: u.moved_on_reason,
        driver_said_so: !!u.driver_said_so,
        unrecorded_cents: u.unrecorded_cents,
        /* driver-close-1: the office's DRIVER SAYS DELIVERED (POST /api/operator/office-complete). */
        office_complete_ok: !!u.office_complete_ok,
        photo_recorded: !!u.photo_recorded,
        close_refused_at: u.close_refused_at || null,
        customer_name: u.customer_name || null,
        driver_name: u.driver_name || null
      });
  }

  /* BUSINESS TRUTH CONVERGES BEFORE ANYONE IS ASKED (5.0H.81E, P0).

     Authoritative completion evidence first closes what it proves (guarded and
     idempotent, so every TODAY load can afford it). What remains is a past day
     HSF has no evidence for at all: one Bray-owned line per date, never one card
     per order, and never a guess about what happened. */
  try {
    /* The contradictions are read alongside the convergence (OCP1) and read again only if
       convergence closed a stop or an order — the only writes here they can see. The ledger
       line it may book lives in a table they never read. */
    const findingsFirst = quiet(findContradictions(db, { today: businessToday() }));
    const converged = await convergeCompletedDeliveries(db, { actor: 'SYSTEM:today' });
    /* A completed delivery also converges to exactly one charge (5.0H.82).
       Invisible here: Lyle is never shown ledger work. */
    await convergeLedger(db, { actor: 'SYSTEM:today' });
    const findings = (converged && converged.changed && converged.changed.length)
      ? await findContradictions(db, { today: businessToday() }) : await findingsFirst;
    const questions = historicalQuestions(findings);
    for (const q of questions) {
      add('WARN', 'HISTORICAL_CLOSEOUT_NEEDED',
        q.date + ': ' + q.count + (q.count === 1 ? ' delivery has' : ' deliveries have') + ' no closeout in HSF',
        'The app has no record that ' + (q.count === 1 ? 'it' : 'they') + ' happened. Confirm what was ' +
          'delivered in MORE → Record a manual day. Nothing is filled in for you.',
        { business_date: q.date, order_ids: q.order_ids,
          recommended_action: 'Record a manual day for ' + q.date });
    }
  } catch (e) { /* reconciliation never blocks the screen */ }

  /* ---- PHASE 4: what depends on the converged truth, started together ---- */
  const dow = new Date(Date.parse(date + 'T12:00:00Z')).getUTCDay();
  const satDate = dow === 6
    ? date
    : new Date(Date.parse(date + 'T12:00:00Z') + (6 - dow) * 86400000).toISOString().slice(0, 10);
  const phonesP = [date, tomorrow].map((day) => phonesNotReady(db, { date: day }).catch(() => []));
  const backOfficeP = quiet(backOfficeNeeds(db));
  const moneyP = quiet(db.prepare(
    `SELECT COUNT(*) AS completed FROM route_stops s
       JOIN routes r ON r.id = s.route_id
      WHERE r.route_date = ? AND s.status = 'COMPLETE'`
  ).bind(date).first());
  const satOrdersP = quiet(db.prepare(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(COALESCE(amount_override_cents, amount_due_cents)), 0) AS cents,
            SUM(CASE WHEN COALESCE(amount_override_cents, amount_due_cents, 0) > 0
                     THEN 1 ELSE 0 END) AS sales,
            SUM(CASE WHEN service_recovery_id IS NOT NULL THEN 1 ELSE 0 END) AS make_goods
       FROM orders
      WHERE COALESCE(planned_date, requested_date) = ?
        AND archived_at IS NULL AND pre_cutover = 0
        AND order_status NOT IN ('CANCELED', 'VOID')`
  ).bind(satDate).first());
  const satAvailP = quiet(db.prepare(
    `SELECT COUNT(*) AS n FROM driver_availability
      WHERE delivery_date = ? AND response = 'YES'`
  ).bind(satDate).first());
  const satRoutesP = quiet(db.prepare(
    `SELECT COUNT(*) AS routes,
            SUM(CASE WHEN r.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
            (SELECT COUNT(*) FROM route_stops s2 JOIN routes r2 ON r2.id = s2.route_id
              WHERE r2.route_date = ? AND r2.status != 'CANCELED') AS stops,
            (SELECT COUNT(*) FROM route_stops s3 JOIN routes r3 ON r3.id = s3.route_id
              WHERE r3.route_date = ? AND r3.status != 'CANCELED' AND s3.status = 'COMPLETE') AS done
       FROM routes r WHERE r.route_date = ? AND r.status != 'CANCELED'`
  ).bind(satDate, satDate, satDate).first());
  /* IS SATURDAY'S MONEY FINISHED? (MB1)
     This was a raw `amount_due - verified_amount` sum, which knew about none of the decisions a
     person had already made: not the amount frozen at approval, not a write-off, not cash
     recorded received without re-typing the figure, and not the day review being confirmed. So
     CLOSE OUT THE MONEY stayed on the screen whatever Lyle did — the "closeout keeps showing
     after confirming" report. One shared derivation answers it now, for every money surface. */
  const satMoneyP = quiet(dayMoneyOpen(db, satDate));
  const receiptsP = quiet(deliveryStatesForDate(db, satDate));
  /* CAN EACH DRIVER LEAVE THE BARN WITH NO SIGNAL (FR1). One row per driver on
     an approved route for the Saturday on the card, asked the night before
     while there is still signal to fix it. Unreadable is null, never "ready". */
  const generationP = currentDriverGeneration(context.env, context.request.url).catch(() => null);
  const phoneRowsP = quiet(generationP
    .then((gen) => phoneReadinessForDay(db, { date: satDate, currentGeneration: gen })));
  /* ONE DAY CARD (OS1-C): the focus day's stage, concern and one action, composed from the reads
     this screen already made plus the day's own facts, all started now so they share batches.
     `?focus=` pins the day. See _lib/day-cycle.mjs. */
  const dayCardP = quiet(Promise.all([generationP, phoneRowsP.catch(() => null)]).then(([gen, rows]) => dayCard(db, {
    today: bizToday, viewer: identity, obligations, messagesDue, unfinished: openStops, viewDate: date,
    todayRoutes: date === bizToday ? routes : null,
    phones: { date: satDate, rows: rows === undefined ? null : rows }, currentGeneration: gen,
    /* Strictly after today (owner cycle defect 4): a closed Saturday gives way to the next one. */
    nextDay: nextDeliveryDay(satDate, bizToday),
    focus: /^\d{4}-\d{2}-\d{2}$/.test(String(url.searchParams.get('focus') || '')) ? url.searchParams.get('focus') : null
  })));

  /* WHOSE PHONE WILL NOT WORK TOMORROW (5.0H.62).

     Asked about the NEXT day with an approved route, because the evening
     before is when this can still be fixed. At the barn on Saturday morning it
     is already too late — there is no signal there, which is the entire
     problem. Nothing appears when every scheduled phone is ready. */
  for (const [di, day] of [date, tomorrow].entries()) {
    const phones = await phonesP[di];
    for (const p of phones) {
      /* NO EVIDENCE IS A WARNING, NOT AN EMERGENCY (5.0H.71). "This phone
         says it cannot run the route" is a harder fact than "this phone has
         not spoken to us"; both need a person, and only one of them is a known
         failure. */
      /* TWO CARD TYPES, BECAUSE THERE ARE TWO JOBS (5.0H.78).

         Most of these are "text Conrad and ask him to open HSF once", which is
         Lyle's. A phone that cannot save anything, or is holding work the
         server refused, is not a text anybody can send — it is HSF failing, and
         no message to a driver fixes it. The type carries that distinction so
         the ownership map stays the one place any of this is decided. */
      add(p.verdict === 'UNKNOWN' || p.verdict === 'NO_EVIDENCE' ? 'WARN' : 'HARD',
        p.owner === 'BRAY' ? 'DRIVER_PHONE_BROKEN' : 'DRIVER_PHONE_NOT_READY',
        p.headline, p.detail || '', {
          driver_id: p.driver_id,
          recommended_action: p.action,
          for_date: day,
          readiness_verdict: p.verdict,
          reason_codes: p.reason_codes,
          checked_at: p.checked_at
        });
    }
  }

  /* ---- what the back office is on the hook for (5.0H.72) ----------------
     People owed, cash still in a driver's pocket, two work records for one
     Saturday, a customer owed a make-up delivery. These are assembled here so
     that they are ranked, counted and owned exactly like every other card
     rather than living on a screen of their own that nobody opens. */
  try {
    for (const n of await backOfficeP) {
      add(n.severity, n.type, n.title, n.detail || '', {
        recommended_action: n.recommended_action,
        driver_id: n.driver_id, work_date: n.work_date,
        record_ids: n.record_ids, owed_cents: n.owed_cents,
        amount_cents: n.amount_cents, people: n.people, items: n.items,
        service_recovery_id: n.service_recovery_id,
        hours_driver_id: n.hours_driver_id || null,
        correction_id: n.correction_id || null, balance_cents: n.balance_cents === undefined ? null : n.balance_cents,
        blocks_delivery: n.blocks_delivery === true
      });
    }
  } catch { /* the back office being unreadable must not take TODAY down */ }

  /* ---- THE SATURDAY, AS ONE STAGE ----

     Harlan's delivery day used to be a whole tab he had to remember to visit,
     and a tab is a job. It is one card now, and the card's only real content is
     which of five things is true right now:

       WHOS_DRIVING   nobody has said they can drive
       PLAN           drivers have, but nothing is assigned
       REVIEW_SEND    a draft exists and has not been approved
       WITH_DRIVERS   approved and on the phones
       CLOSE_MONEY    every stop is done and money is still out
       DONE           done and paid

     Derived here rather than in the browser so the rule is one rule, and so a
     test can assert it without a DOM. */

  /* THREE PAID ORDERS AND ONE FREE ONE IS FOUR DELIVERIES (5.0H.74).
   *
   * The owner said there were four orders this Saturday and HSF reported three,
   * because one of them is a make-good and a make-good is not a sale. Both were
   * true and only one was useful: somebody loads, drives and stacks four times,
   * and the driver is paid for four.
   *
   * So the count is deliveries — which it already was, the moment a make-good
   * became an ordinary order — and the money is separated out beside it. The
   * revenue figure was already right, because a complimentary order carries an
   * override of zero and sums to nothing. What was missing was the sentence
   * that tells a person why four deliveries are worth three orders' money. */
  const satOrders = await satOrdersP;

  const satAvail = await satAvailP;

  const satRoutes = await satRoutesP;

  /* What is still out on the day, and whether anything is left to do about it. Tips are never
     in this figure; they were never HSF revenue. */
  const satMoney = await satMoneyP;

  const sOrders = Number((satOrders && satOrders.n) || 0);
  const sCents = Number((satOrders && satOrders.cents) || 0);
  const sAvail = Number((satAvail && satAvail.n) || 0);
  const sRoutes = Number((satRoutes && satRoutes.routes) || 0);
  const sApproved = Number((satRoutes && satRoutes.approved) || 0);
  const sStops = Number((satRoutes && satRoutes.stops) || 0);
  const sDone = Number((satRoutes && satRoutes.done) || 0);
  const sMoney = satMoney || null;
  /* Known open money, for the screens that print a figure. Deliveries whose collection
     nobody recorded are counted, never priced. */
  const sOwed = Number((sMoney && sMoney.known_open_cents) || 0);
  const sMoneyOpen = !!(sMoney && sMoney.open);

  /* THE SIX SHAPES A DAY CAN BE IN (5.0H.58, Phase 4).

     `stage` is the older, finer answer and every screen that reads it keeps
     working. `lifecycle` is the coarse one the TODAY screen lays itself out
     from, and it exists because one of the six was missing: WITH_DRIVERS
     covered both "sent, and nobody has left the barn" and "three drivers are
     out there right now". Those are different days and need different screens.

     RUNNING requires somebody to actually be working, which since Phase 3 is a
     server fact and not a guess — see functions/_lib/work-state.mjs. */
  /* THE PLAN IS NOT COMPUTED HERE (5.0H.78).

     The first version of the preflight ran `planDay` inside this endpoint, so
     every load of TODAY solved a routing problem. On a database with a real
     day's orders that made the screen slow enough that the stage card had not
     rendered when the browser suites looked for it — seven of them reported
     NO_STAGE_CARD, and the same slowness would have reached Lyle's phone as a
     screen that takes seconds to appear.

     TODAY answers what is true. The preflight, which needs a route solved to
     know how long the day is, is its own request and arrives a moment later.
     A screen that paints immediately and fills in one card is better than a
     screen that waits for the optimizer. */
  let stage, stageAction, stageLabel;
  if (sStops && sDone >= sStops && sRoutes && sApproved >= sRoutes) {
    stage = sMoneyOpen ? 'CLOSE_MONEY' : 'DONE';
    stageLabel = sMoneyOpen ? 'Everyone has been delivered' : 'Saturday is done';
    stageAction = sMoneyOpen ? 'CLOSE OUT THE MONEY' : 'SEE SATURDAY';
  } else if (sRoutes && sApproved >= sRoutes) {
    stage = 'WITH_DRIVERS';
    stageLabel = "Saturday is on the drivers' phones";
    stageAction = 'SEE SATURDAY';
  } else if (sStops) {
    stage = 'REVIEW_SEND';
    stageLabel = 'A plan is ready for you to look at';
    stageAction = 'REVIEW & SEND SATURDAY';
  } else if (!sOrders) {
    /* NO DELIVERIES MEANS NO DECISION (5.0H.52, Part 8).
     *
     * This fell through to "Nobody has said they can drive yet — WHO'S
     * DRIVING?" on a Saturday with zero orders, which reads as a problem and
     * asks for an answer to a question nobody has. A screenshot caught it
     * saying 0 orders, $0 booked, 0 drivers can go, and then demanding driver
     * availability for a day with nothing to deliver.
     *
     * Asking teenagers to hold a Saturday for no work is worse than useless —
     * it is the software creating work for two people at once. */
    stage = 'NO_DELIVERIES';
    stageLabel = 'Nothing booked for this Saturday';
    stageAction = null;
  } else if (sAvail) {
    stage = 'PLAN';
    /* THE STORED STAFFING ANSWER'S COUNTS, NOT A COUNT OF YES ROWS (OS1 review S6), so this line
       can never contradict the day card beside it. */
    stageLabel = planStageLabel(await storedStaffing(db, satDate).catch(() => null));
    stageAction = 'PLAN SATURDAY';
  } else {
    stage = 'WHOS_DRIVING';
    stageLabel = 'Nobody has said they can drive yet';
    stageAction = "WHO'S DRIVING?";
  }

  /* HOW THE DAY IS ACTUALLY GOING (5.0H.44).
     
     Only once the routes are on the phones — before that there is no progress
     to report, and after everything is delivered the numbers are history that
     the MONEY screen already owns. This is a read: it computes a projection
     from the frozen baseline and the events drivers have reported, and writes
     nothing. No route version is created. See _lib/reprediction.mjs. */
  let live = null;
  if (stage === 'WITH_DRIVERS' || stage === 'CLOSE_MONEY') {
    try {
      live = await liveProgress(db, satDate);
    } catch (e) {
      /* A projection is a convenience, not a fact the day depends on. If it
         cannot be computed the TODAY screen still has to load — showing no
         projection is honest, and showing a broken screen is not. */
      live = null;
    }
  }

  /* ---- CUSTOMER PROMISES, AGAINST THE LIVE FORECAST (OCP1) ----

     Only on the delivery day, only for real promises (time_commitment), and only from the live
     forecast — never from what a customer was last told. The level carries its own memory
     (operator_events), so a forecast wobbling across a line is one card and one buzz, not a
     storm. A customer update is prepared once the forecast is clearly outside the promise; HSF
     never sends it. See promise-risk.mjs. */
  let promise = { risks: [], activated: [] };
  /* The promises at risk are TODAY's, whatever day is on screen, and on any weekday HSF delivers:
     the Saturday's live projection is reused when today is that Saturday; otherwise today is asked
     directly — but only when it has an approved route to ask about. */
  const todayRoutesKnown = date === bizToday;
  const todayHasApproved = todayRoutesKnown && routes.some((r) => r.status === 'APPROVED');
  try {
    if (live && live.is_delivery_day) {
      promise = await evaluatePromiseRisk(db, { date: satDate, live, actor: identity });
    } else if (satDate !== bizToday && (todayHasApproved || !todayRoutesKnown)) {
      promise = await evaluatePromiseRisk(db, { date: bizToday, actor: identity });
    }
  } catch { promise = { risks: [], activated: [] }; }
  const RISK_SEVERITY = { ATTENTION: 'WARN', PUSH: 'HARD', URGENT: 'CRITICAL', MISS: 'CRITICAL' };
  for (const r of promise.risks) {
    /* A PROMISE STILL KEPT, WITH NOTHING TO DO, IS NOT A CARD (DP1). ATTENTION means minutes to
       spare and no customer update to send; the card said "Nothing to send the customer", before
       the route started and mid-run alike. It stays in WHAT CHANGED (the event is recorded above);
       TODAY lists what needs a person. */
    if (r.level === 'ATTENTION' && !(r.customer_update && r.customer_update.needed)) continue;
    const first = properFirstName(r.customer_name) || 'A customer';
    const draft = r.customer_update || {};
    /* ARRIVE OR FINISH, SAID AS MEASURED (promise-arrival-1, production 2026-10-24). A texted window is an arrival
       window, so the card leads with the forecast arrival against it and gives the finish as information only ("done
       about 4:39"); a customer's own done-by window leads with the finish. The card said "arrive ... and finish" for
       both, and its title called a kept arrival promise a miss. */
    const byArrival = r.measures === 'ARRIVAL';
    const driverWith = r.driver_name ? ' with ' + String(r.driver_name).split(' ')[0] : '';
    add(RISK_SEVERITY[r.level] || 'WARN', 'PROMISE_AT_RISK',
      first + ' \u2014 ' + r.words.toLowerCase() +
        (r.minutes_over ? ' by ' + r.minutes_over + ' min' : ' (' + r.slack_minutes + ' min to spare)'),
      (byArrival
        ? 'Told: arriving within ' + r.promise + '. Forecast to arrive ' + fmtClock(r.forecast_arrival_min) + driverWith +
          ' (done about ' + fmtClock(r.forecast_finish_min) + ').'
        : 'Promised ' + r.promise + ', finished by its end. Forecast to arrive ' + fmtClock(r.forecast_arrival_min) +
          (r.waits_minutes ? ' (waits ' + r.waits_minutes + ' min for the window)' : '') +
          ' and finish ' + fmtClock(r.forecast_finish_min) + driverWith + '.') +
        /* WHAT CHANGED (CUSTOMER PROMISE 2): the arrival the approved plan froze, beside the
           forecast, so Lyle can see how far the day has moved without opening anything. */
        (Number.isFinite(Number(r.planned_arrival_min)) && r.planned_arrival_min !== null
          ? ' The plan had them at ' + fmtClock(r.planned_arrival_min) + '.' : '') +
        (r.projection_is_stale ? ' The last report from the driver is old, so this is a guess.' : ''),
      { route_stop_id: r.route_stop_id, order_id: r.order_id, driver_id: r.driver_id,
        promise_level: r.level, slack_minutes: r.slack_minutes, minutes_over: r.minutes_over,
        promise_basis: r.promise_basis || null, promise_measures: r.measures || null,
        urgent: r.level === 'URGENT' || r.level === 'MISS',
        customer_update: draft.needed ? { reason: draft.reason, text: draft.text || null,
          why: draft.why || null, sends_itself: false } : null,
        recommended_action: draft.text ? 'Text ' + first + ' \u2014 the update is written below. HSF does not send it.'
          : (draft.needed ? draft.why
            : (r.level === 'MISS' ? 'A few minutes over. Watching it; no customer update yet.'
              : 'Nothing to send the customer. Worth a call to the driver if it keeps slipping.')) });
  }
  /* A LATE ROUTE'S CUSTOMERS, AGAINST THE WINDOW THEY WERE TEXTED (live-dispatch-1, ON_TIME_ROOT_CAUSE fix #3): Ms. Stoddard's
     delay text went out 25 minutes after her window closed, Mr. Mullingham got none. The moment a route's delay (from the last
     stop finished, or a driver not moving on since) puts a customer past the end of the window we texted, the update is
     written on the same PROMISE_AT_RISK card (COPY, Lyle sends it). Only stops the live forecast did not already flag. */
  try {
    const flagged = new Set(promise.risks.map((r) => r.route_stop_id));
    const lateCs = date === bizToday ? await runningLateCustomers(db, (await progressP) || {}, { date, actor: identity }) : [];
    for (const c of lateCs) {
      if (flagged.has(c.route_stop_id)) {
        /* The live forecast flagged it but held the text (a report "too old to give a customer a time": exactly how the
           11/7 texts went out late or never). The route's delay already says they will be late, so the text is written
           now, on the same card; the advice to call the driver stays beside it. */
        const card = needs.find((n) => n.type === 'PROMISE_AT_RISK' && n.route_stop_id === c.route_stop_id);
        if (card && c.text && !(card.customer_update && card.customer_update.text)) {
          card.customer_update = { reason: 'RUNNING_LATE', text: c.text, why: (card.customer_update && card.customer_update.why) || null,
            sends_itself: false };
          card.running_late = true;
          card.recommended_action = 'Text ' + (properFirstName(c.name) || 'them') + ' now, before it gets later. The update is written below.' +
            (card.customer_update.why ? ' ' + card.customer_update.why : '');
        }
        continue;
      }
      const first = properFirstName(c.name) || 'A customer';
      const dfirst = String(c.driver_name || 'the driver').split(' ')[0];
      add('HARD', 'PROMISE_AT_RISK', first + ' \u2014 running late by about ' + c.minutes_over + ' min',
        'Told: ' + c.window_start_clock + ' to ' + c.window_end_clock + '. ' + dfirst + ' is about ' + c.delay_min +
          ' min behind his plan, so about ' + c.now_clock + '. The plan had them at ' + c.planned_clock + '.',
        { route_stop_id: c.route_stop_id, order_id: c.order_id, driver_id: c.driver_id, promise_level: 'MISS',
          minutes_over: c.minutes_over, promise_basis: c.window_basis, promise_measures: 'ARRIVAL', running_late: true,
          customer_update: { reason: 'RUNNING_LATE', text: c.text || null, why: c.why || null, sends_itself: false },
          recommended_action: c.text ? 'Text ' + first + ' now, before the window ends. The update is written below.' : (c.why || 'Text them.') });
    }
  } catch { /* the live forecast's cards stand */ }
  if (promise.activated && promise.activated.length && typeof context.waitUntil === 'function') {
    context.waitUntil(dispatchPushes(rawDb, context.env, promise.activated).catch(() => null));
  }

  /* WHAT IS URGENT, said once, here: the few things that cannot wait for the list. */
  for (const n of needs) {
    if (n.type === 'DRIVER_DROPPED_OUT' || (n.type === 'ROUTE_NOT_STARTED' && n.late_level === 'NO_SHOW') ||
        (n.type === 'DRIVER_LATE_TO_BARN' && n.severity === 'CRITICAL') ||
        (n.type === 'OBLIGATION_SOURCE_STALLED' && n.entity_id === 'ORDER_SYNC' && n.severity === 'CRITICAL')) {
      n.urgent = true;
    }
  }

  /* WITHIN A SEVERITY, THE CUSTOMER WHO HAS AN ISSUE COMES FIRST (day-after-1). An open customer issue (a
     service-recovery case) outranks the other cards of its severity. (The day-after texts are no longer a card here:
     followups-card-1.) Array.sort is stable, so everything else keeps the order it was built in. */
  /* AND THE RIDE-ALONG MARKER COMES LAST IN ITS SEVERITY (release-c-1). "First routes: ride-along with Lyle" is a
     plain marker for the day, not something that went wrong; built in the route loop, it led TODAY ahead of a later
     WARN about the same driver's phone not sharing location (operator-location-permission), so the problem Lyle can
     fix was folded under "more things" behind it. */
  const tiebreak = (n) => (n.type === 'SERVICE_RECOVERY_DUE' ? -1 : n.type === 'DRIVER_FIRST_ROUTES' ? 1 : 0);
  needs.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || tiebreak(a) - tiebreak(b));

  /* ---- whose job is this? (5.0H.72) ----------------------------------------

     The owner split the work: Lyle runs the customer and delivery side, Bray
     owns the back office and HSF itself. This is where that becomes real.

     IT HAPPENS HERE, BEFORE THE BANDS, ON PURPOSE. Hiding a card in the
     browser would leave the badge counting it, the overflow counting it, and
     every other reader of `needs_you` counting it — so Lyle would be told nine
     things needed him while six were on the screen. Ownership is a property of
     the work, and it is decided once, where the work is assembled.

     NOTHING IS HIDDEN, ONLY REASSIGNED. The other owner's count travels with
     the response, so a screen can say "and 3 for Bray" rather than pretending
     that work does not exist. MONEY is still one tap away for either of them.
     This decides whose TODAY it lands on, not who is allowed to look. */
  /* ONE CUSTOMER, ONE CONCERN (CL1). Before ownership, because a customer's concerns can belong
     to two different owners and the duplicate is invisible to each of them alone. Money is
     deliberately excluded (NEVER_A_CUSTOMER_CONCERN): a customer who owes money and also needs a
     text has two real problems, and folding one into the other loses a fact rather than a
     duplicate. Urgent cards are never folded. */
  /* WHERE A NOTIFICATION LANDS (notify-lyle-1). Each card carries the keys a push names
     (notify-rules.mjs cardKeyFor), so a tap on the lock screen opens this exact card. A card folded
     behind a customer's one card is reached through that card. */
  for (const n of needs) n.card_keys = cardKeysOfNeed(n);
  const snoozed = await snoozedP;
  let snoozedHidden = 0;
  if (snoozed.size) {
    for (let i = needs.length - 1; i >= 0; i--) {
      if (isSnoozed(snoozed, needs[i].card_keys)) { needs.splice(i, 1); snoozedHidden++; }
    }
  }
  const grouped = oneCardPerCustomer(needs);
  for (const h of grouped.hidden || []) {
    if (!h.card_keys || !h.card_keys.length) continue;
    const k = concernKeyOf(h);
    const host = k && grouped.kept.find((c) => c.customer_concern && concernKeyOf(c) === k);
    if (host) host.card_keys = (host.card_keys || []).concat(h.card_keys);
  }
  needs.length = 0;
  for (const n of grouped.kept) needs.push(n);
  const hiddenByConcern = grouped.hidden.length;

  const owned = assignOwnership(needs);
  const forMe = owned.filter((n) => viewAll || isMine(n, identity));
  const forOther = owned.filter((n) => !viewAll && !isMine(n, identity));
  const otherOwner = identity === OWNERS.BRAY ? OWNERS.LYLE
    : (identity === OWNERS.LYLE ? OWNERS.BRAY : null);
  needs.length = 0;
  for (const n of forMe) needs.push(n);

  /* THE DAY CARD, AND WHAT FOLDS UNDER IT (OS1-C). Per viewer, after the owner split, so a card
     folds only under the card of the person it belongs to. Folded cards stay in the list, tagged;
     the screen shows them under the day card and the badge counts them once. */
  let day = null;
  try { day = await dayCardP; } catch { day = null; }
  const folded = day && day.cycle ? foldDayCards(needs, { date: day.cycle.date, obligations, viewDate: date }) : [];
  const isFolded = (n) => n.folded_under === 'DAY_CARD';

  /* BOOKS, AND WHAT IS NOT FOR TODAY (books-rhythm-1, today-present.mjs). The back-office cards about the open days become
     one "Books to close" card; review matching while nothing recent needs it, and a group-text card for a day that is not
     short, live on their own screens; past the first ten, the rest can wait. Tagged, never removed: every card is still in
     needs_you, and the screen draws the folded ones inside the books card or behind "more". */
  const presentStarted = Date.now();
  const booksSum = await booksP;
  const reads = await presentReads(db, needs, { today: businessToday(), feedConnected: !!feedConfig(context.env).connected })
    .catch(() => ({ entryDay: new Map(), reviewsVisible: true, shortDays: null }));
  const otherThing = (n) => n.severity !== 'INFO' && n.type !== 'PROMISE_AT_RISK' && !/^CUSTOMER_MESSAGE_/.test(String(n.type || '')) &&
    n.type !== 'DRIVER_PHONE_NEEDS_APPROVAL' && n.type !== 'OPERATOR_PHONE_NEEDS_APPROVAL';
  const presented = presentToday(needs, { today: businessToday(), summary: booksSum, entryDay: reads.entryDay,
    reviewsVisible: reads.reviewsVisible, shortDays: reads.shortDays, isOtherThing: otherThing });
  if (presented.booksCard) {
    const card = assignOwnership([presented.booksCard])[0];
    const at = needs.findIndex((n) => n.folded_under === 'BOOKS');
    if (at >= 0) needs.splice(at, 0, card); else needs.push(card);
  }
  const presentMs = Date.now() - presentStarted;
  const offToday = (n) => n.folded_under === 'BOOKS' || n.folded_under === 'ELSEWHERE';

  /* A list of two hundred things is the same as no list. The worst items are
     returned in full and the rest are counted, so the screen stays a place you
     can act from rather than a wall to scroll past. */
  const LIMIT = 40;
  /* Three bands, and only the middle one is ever cut.

     A phone waiting to be approved is someone standing still, right now,
     unable to start work until a person taps a button — so it is never
     truncated, however many older alerts are queued behind it. Standing
     reminders are never cut either; they sort last by design and would
     otherwise be the first thing a busy day silently dropped. Everything
     else is capped so the screen stays a place you can act from. */
  /* Approvals and customer messages both have a person waiting on the other
     end — a driver who cannot start, or a customer who is owed a text before a
     delivery. Neither is allowed to fall off the bottom of a busy list. */
  const isApproval = (n) => n.type === 'DRIVER_PHONE_NEEDS_APPROVAL' ||
                            n.type === 'OPERATOR_PHONE_NEEDS_APPROVAL' ||
                            n.type === 'CUSTOMER_MESSAGE_ACK' ||
                            n.type === 'CUSTOMER_MESSAGE_DAY_BEFORE';
  /* A STANDING REMINDER IS NOT A DERIVED ONE.

     Capping "reminders" as one band cut CHECK CUSTOMER TEXTS off the screen the
     moment 7,070 per-review obligations existed — the exact failure the old
     no-cap exemption was there to prevent, reintroduced from the other end.
     They are two different kinds of thing wearing the same INFO badge:

       * STANDING: a fixed, tiny set the owner needs every single day. Never
         cut, because there are never enough of them to be a problem.
       * DERIVED: one per review, per order, per whatever. Unbounded by nature,
         so this is the band that has to have a ceiling. */
  const STANDING = new Set(['CHECK_TEXTS', 'QUO_REPLIES']);
  const isStanding = (n) => STANDING.has(n.type);

  /* A WAITING PHONE OUTRANKS A ROUTINE MESSAGE (5.0H.13).

     The approvals band is capped at 25, and it was ordered by age. On a real
     backlog that means twenty-five old acknowledgment drafts sit in front of a
     driver standing in the barn with an unpaired phone — the one card that is
     blocking a person right now, pushed off the screen by the least urgent
     thing in the band. It was caught twice by tests looking for a brand-new
     card and finding only CUSTOMER_MESSAGE_ACK; that is the product failing,
     not the tests.

     Someone waiting on a decision to start work comes first. Everything else
     keeps its existing order behind them. */
  const APPROVAL_PRIORITY = {
    DRIVER_PHONE_NEEDS_APPROVAL: 0,
    OPERATOR_PHONE_NEEDS_APPROVAL: 0,
    CUSTOMER_MESSAGE_DAY_BEFORE: 1,
    CUSTOMER_MESSAGE_ACK: 2
  };
  const approvals = needs.filter(isApproval).sort((a, b) =>
    (APPROVAL_PRIORITY[a.type] === undefined ? 3 : APPROVAL_PRIORITY[a.type]) -
    (APPROVAL_PRIORITY[b.type] === undefined ? 3 : APPROVAL_PRIORITY[b.type]));
  const standing = needs.filter((n) => n.severity === 'INFO' && !isApproval(n) && isStanding(n));
  const reminders = needs.filter((n) => n.severity === 'INFO' && !isApproval(n) && !isStanding(n));
  /* A CUSTOMER'S PROMISE AT RISK IS NEVER CUT (OCP1). The gate's crowded database proved it: forty
     older HARD cards filled the band and an ATTENTION promise fell off TODAY's answer. They are
     bounded by the day's stops, so they get their own band, ahead of the capped one. */
  const isPromise = (n) => n.type === 'PROMISE_AT_RISK';
  const promises = needs.filter((n) => isPromise(n) && !isApproval(n));
  const actionable = needs.filter((n) => n.severity !== 'INFO' && !isApproval(n) && !isPromise(n));

  /* 5.0H.2 — EVERY BAND IS CAPPED, INCLUDING THIS ONE.

     Exempting approvals from the cap was right in intent and wrong in effect.
     Measuring the screen on a 375-point phone with a backlog of pending
     acknowledgments produced 5,273 cards and a page 904,953 points tall: not a
     list a person can act from, and on a real iPhone a scroll that stutters and
     a tab that can be dropped for memory. An unusable screen protects nobody.

     So the promise is kept a different way. Each band keeps its own cap AND its
     own overflow count, so an approval can never be silently swallowed by a
     hundred older alerts — the screen says, in the approvals band itself, how
     many more are waiting. Nothing disappears without being counted. */
  const APPROVAL_LIMIT = 25;
  const REMINDER_LIMIT = 10;

  /* A PHONE THAT WILL NOT WORK TOMORROW IS NEVER THE THING THAT GETS CUT
     (5.0H.71, Phase 4).

     Measured: a database holding 37 critical and hard items filled the
     actionable band before the warning that a scheduled driver's phone cannot
     examine itself was reached, and the card vanished — counted in
     needs_more, but gone from the screen on the one evening it can still be
     acted on. At the barn on Saturday morning there is no signal left to fix
     it with, so this is the one warning that cannot be deferred to a quieter
     day the way an unpaid invoice can.

     It is the same rule this file already applies twice — a bounded class must
     not be pushed off by an unbounded one. Phone warnings are bounded by the
     number of drivers scheduled, which at HSF is one to three, so keeping all
     of them costs the screen nothing. They stay in their normal sorted place
     when they fit; only the ones the cap would have dropped are added back. */
  /* AND THE BACK OFFICE'S TWO SUMMARY CARDS (5.0H.72).

     EMPLOYEE_OWED and CASH_WITH_DRIVER are bounded more strongly than the
     phone warnings: there is exactly ONE of each however many people are owed
     or however many pockets hold cash, because they are totals rather than one
     card per row. Losing them off the bottom would mean the screen Bray owns
     silently stops mentioning the two things he owns it for.

     SERVICE_RECOVERY_DUE AND POSSIBLE_DUPLICATE_WORK ARE NOT ON THIS LIST, and
     the first version of this had them. They are one card per open make-good
     and one per disputed day — unbounded by nature, exactly like the derived
     reminders this file already learned to cap. Rescuing them made the
     returned list unbounded again, which `preauth-logistics` caught by
     measuring the response rather than trusting the reasoning.

     THE CEILING BELOW IS THE SECOND HALF OF THAT LESSON. Even a set of types
     believed to be bounded gets a hard limit, so that a wrong belief costs a
     truncated card rather than a screen a phone cannot render. */
  /* SERVICE_RECOVERY_DUE JOINED THIS LIST IN 5.0H.73, and the reasoning that
     kept it off in 5.0H.72 is worth keeping next to it.

     It was excluded because it is one card per open make-good rather than a
     total, which made the rescued set unbounded. That was correct, and the fix
     was the ceiling below rather than the exclusion — because the owner's
     actual complaint this pass was "Manual order for [a customer] still NOT showing",
     about a make-up delivery that HSF was holding and rendering nowhere. A
     promise to a customer that can silently fall off the bottom of a list is
     the thing being fixed, so it cannot be the thing that falls off.

     The ceiling is what makes that safe: eight is more make-goods than HSF has
     ever owed at once, and if it ever owes more, the rest are counted in the
     overflow like anything else rather than growing the page without limit. */
  const NEVER_CUT = new Set([
    'DRIVER_PHONE_NOT_READY', 'DRIVER_PHONE_BROKEN',
    'EMPLOYEE_OWED', 'CASH_WITH_DRIVER',
    /* Lyle's one money card: a driver is back and his cash is not confirmed. Bounded: six at most (back-office.mjs). */
    'CASH_HANDOVER',
    'SERVICE_RECOVERY_DUE',
    /* A customer's promise at risk on the day itself is bounded by the day's stops and is the
       one thing TODAY exists to show early (OCP1). */
    'PROMISE_AT_RISK',
    /* THE DAY-AFTER REVIEW IS NOT AN OPTIONAL CARD (CL1). The owner finished a Saturday, opened
       this screen on Sunday morning looking for exactly this, and found nothing — which is why
       the card exists at all. It was still subject to the forty-card cap, so a busy week could
       push a Saturday's review off the screen and the money for that day with it. Bounded by the
       thirty-day catch-up window, so this cannot grow without limit. */
    'OBLIGATION_DAY_REVIEW',
    /* A CARD A NOTIFICATION OPENS MUST BE ON THE SCREEN IT OPENS (notify-lyle-1). A driver who has
       not left, or whose truck blocks his route: bounded by the drivers on the day, and each one is
       something Lyle's phone may just have buzzed about. (A dropped driver is CRITICAL and urgent,
       so it sorts to the top and is never the card the cap reaches; the set is ten.) The day-after line that made it
       eleven is gone from this list (followups-card-1): the follow-up texts are the top card, outside the capped list. */
    'ROUTE_NOT_STARTED', 'OBLIGATION_DRIVER_TRUCK_CHANGE', 'OBLIGATION_DRIVER_NEEDS_TRUCK',
    /* on-time-1: a driver late to the barn, one per driver on the day, the card a not-left push opens. */
    'DRIVER_LATE_TO_BARN',
    /* live-dispatch-1: a driver stalled between stops, one per driver on the day. */
    'DRIVER_STALLED',
    /* FIRST ROUTES: RIDE-ALONG WITH LYLE (release-c-1). It replaced DRIVER_NOT_TRAINED, which was CRITICAL and
       sorted to the top; as a WARN it sorted below forty older HARD cards in the gate's crowded database and fell
       off Lyle's TODAY on the one day it is true. Bounded: one per new driver on the day's routes. */
    'DRIVER_FIRST_ROUTES'
  ]);
  const RESCUE_LIMIT = 8;
  /* ?uncut=1 (test controls only, see above): the cut falls past the end, so nothing is cut. */
  const CUT = uncut ? actionable.length : LIMIT;
  const actionableShown = uncut ? actionable.slice() : actionable.slice(0, LIMIT);
  /* THE DAY'S OWN UNFINISHED CUSTOMERS ARE NEVER CUT (release-c-1 gate, 40bb5632 round 1). A driver who parked at
     the next customer with the last one still open is exactly what Lyle must see on that day, and the HARD card
     sat at the forty-card margin of the gate's crowded database: one morning's extra cards pushed it off. Only the
     VIEWED day's stops (the read looks back three weeks, which is unbounded in the same sense as the derived
     reminders), so the set is bounded by that day's stops, under its own ceiling; anything past it is counted in
     needs_more like everything else. */
  const DAY_UNFINISHED_LIMIT = 12;
  const dayUnfinished = (n) => n.type === 'STOP_LEFT_UNFINISHED' && n.route_date === date;
  const rescuedPhones = actionable.slice(CUT)
    .filter((n) => NEVER_CUT.has(n.type))
    .slice(0, RESCUE_LIMIT)
    .concat(actionable.slice(CUT).filter(dayUnfinished).slice(0, DAY_UNFINISHED_LIMIT))
    /* THE ONE BOOKS CARD IS NEVER CUT (books-rhythm-1). It stands for the day-after reviews it folded, which NEVER_CUT
       keeps on TODAY; there is exactly one, so it does not join that set (today-cap-invariant keeps it small) but is
       rescued here the same way. */
    .concat(actionable.slice(CUT).filter((n) => n.type === 'BOOKS_TO_CLOSE').slice(0, 1))
    /* Still worst-first (release-k-1): the three rescued sets are joined, and the books card takes the severity of what it
       folds, so a HARD one must not land after a WARN rescued card. Stable: same-severity cards keep their order. */
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));

  const PROMISE_LIMIT = 25;
  const shown = promises.slice(0, PROMISE_LIMIT)
    .concat(approvals.slice(0, APPROVAL_LIMIT))
    .concat(actionableShown)
    .concat(rescuedPhones)
    .concat(standing)
    .concat(reminders.slice(0, REMINDER_LIMIT));

  /* THE NUMBER ON THE TAB, DECIDED ONCE, HERE (5.0H.48B, Part 11).

     The badge is the first thing Harlan sees and the only thing he sees when
     the app is in his pocket, so it has to mean one thing: HOW MANY DECISIONS
     ACTUALLY NEED HIM NOW.

     It was computed in the browser, over the CAPPED list, which made it a count
     of what happened to fit on the screen — the screen said 27 while this
     endpoint said 58 about the same morning. And nothing said what the number
     was allowed to include.

     It counts a decision, not a row:
       · a real problem or an approval waiting on him counts;
       · every unpaid delivery is ONE job — open MONEY and work through it —
         not one alarm per customer;
       · a healthy state, the wood reminder, a normal reload, a driver making
         normal progress, an already-resolved item, and every standing
         housekeeping reminder count for NOTHING.

     On production this morning that is 1: acknowledge the one open order. A
     database seeded with twenty-five practice orders correctly reads higher —
     those are genuine outstanding acknowledgements, not warnings about the
     test environment. */
  const MONEY_KINDS = /^(MONEY|PAYMENT|UNPAID|RECONCILE)/;
  const isMoneyJob = (n) => MONEY_KINDS.test(String(n.type || '')) ||
    /money|paid|payment|owes|owed/i.test(String(n.title || ''));

  /* WHAT A BADGE IS ALLOWED TO MEAN (5.0H.58, Phase 4).
   *
   * The owner's screenshot showed a navigation badge reading 366. Every one of
   * those was a routine acknowledgement for an order that had been sitting in
   * the book for months — real records, and not one of them work that needed
   * doing that morning. A number that large stops being read at all, which is
   * worse than no number: it trains a person to ignore the one place the app
   * has to shout from.
   *
   * So a routine customer message counts toward the badge only while the
   * delivery it is about is still ahead, or was in the last few days. An
   * acknowledgement for a delivery in January is history. It stays on the
   * screen, it stays in needs_totals, and it stops inflating the badge.
   *
   * Anything OVERDUE, and anything that is not a routine message — a driver
   * with no truck, a route that cannot be sent, a phone that has two devices —
   * counts whatever its date, because those are what a badge is for. */
  const ROUTINE_MESSAGE = /^CUSTOMER_MESSAGE_/;
  const dayMs = 86400000;
  const nowMs = Date.parse(date + 'T12:00:00Z');
  const isCurrentWork = (n) => {
    /* 5.0H.81E: a past day to confirm is history by definition. It stays on
       Bray's screen and in the totals, and never inflates a badge. */
    if (String(n.type || '') === 'HISTORICAL_CLOSEOUT_NEEDED') return false;
    if (!ROUTINE_MESSAGE.test(String(n.type || ''))) return true;
    if (String(n.due_status || '').toUpperCase() === 'OVERDUE') return true;
    const when = n.delivery_date ? Date.parse(n.delivery_date + 'T12:00:00Z') : NaN;
    if (!isFinite(when) || !isFinite(nowMs)) return true;   // no date: never hidden
    const daysAway = (when - nowMs) / dayMs;
    return daysAway >= -4 && daysAway <= 21;
  };

  /* A card folded into the books card is that card's one decision; a card that lives on another screen is not TODAY's. */
  const decisions = promises.concat(approvals, actionable).filter(isCurrentWork).filter((n) => !offToday(n));
  const moneyJobs = decisions.filter(isMoneyJob);
  /* Everything folded under the day card is ONE decision: the card's own action (OS1-C). */
  const dayJobs = decisions.filter((n) => isFolded(n) && !isMoneyJob(n));
  const actionCount = decisions.filter((n) => !isMoneyJob(n) && !isFolded(n)).length +
    (moneyJobs.length ? 1 : 0) + (dayJobs.length ? 1 : 0);
  /* Said out loud, because a number that is smaller than the list under it
     needs to explain itself rather than look like a bug. */
  const backlogNotCounted = promises.concat(approvals, actionable).length - decisions.length;

  const hidden = actionable.length - Math.min(actionable.length, CUT) -
    rescuedPhones.length;
  const hiddenApprovals = approvals.length - Math.min(approvals.length, APPROVAL_LIMIT);
  const hiddenReminders = reminders.length - Math.min(reminders.length, REMINDER_LIMIT);

  /* ---- the quiet part: how the day is actually going ---- */
  /* WHAT EACH DRIVER IS ACTUALLY DOING (5.0H.58, Phase 3). Derived on the
     server from the route, the departure record and the stops — never from
     what a phone last told itself. A driver who opened the app, read the
     route, looked at the map or practised is NOT WORKING, and this is the
     one place that decides it. */
  const dayRoutes = [];
  for (const r of routes) {
    /* Computed once, earlier, where the closeout card is raised — a second
       call here would ask the same question of the same database twice. */
    const work = workByRoute.get(r.id) || await workStateFor(db, r.driver_id, { date });
    dayRoutes.push({
      route_id: r.id, driver_id: r.driver_id, driver_name: r.driver_name,
      status: r.status, version: r.version,
      stops: Number(r.stop_count), completed: Number(r.done_count),
      paired: !!r.devices, training_status: r.training_status,
      work_state: work.state, working: work.working, work_words: work.words,
      started_at: work.started_at,
      closed_at: work.closed_at || null,
      day_close: work.day_close || null
    });

  }
  const anyoneWorking = dayRoutes.some((r) => r.working);

  const money = await moneyP;

  /* THE SIX LIFECYCLES, and the one distinction the old `stage` could not
     make. WITH_DRIVERS meant both "sent, and nobody has left the barn yet" and
     "three drivers are out there right now", which are different screens.

     SENT and RUNNING are told apart by a server fact, not a guess: whether any
     driver has actually departed. */
  const lifecycle =
    stage === 'NO_DELIVERIES' ? 'EMPTY'
    : stage === 'DONE' ? 'COMPLETE'
    : stage === 'CLOSE_MONEY' ? 'CLOSEOUT'
    : stage === 'WITH_DRIVERS' ? (anyoneWorking || sDone > 0 ? 'RUNNING' : 'SENT')
    : stage === 'REVIEW_SEND' ? 'READY_TO_SEND'
    : 'PREP';

  /* ONE ROW PER DRIVER, built from three things that already existed and were
     never brought together on this screen: the route and its work state, the
     live projection, and the route-delivery receipt. */
  const receipts = await receiptsP;
  let phoneRows = null;
  try { phoneRows = await phoneRowsP; } catch { phoneRows = null; }
  const liveByDriver = new Map();
  for (const d of ((live && live.drivers) || [])) liveByDriver.set(d.driver_id, d);

  /* THE WOOD EACH DRIVER SAID IS ON HIS TRUCK (wood-at-barn-1), per load, once he has said it. */
  const woodsByRoute = await loadWoodsByRoute(db, dayRoutes.map((r) => r.route_id)).catch(() => new Map());
  const driverRows = dayRoutes.map((r) => {
    const lv = liveByDriver.get(r.driver_id) || null;
    const rc = receipts.get(r.route_id) || null;
    const nextStop = lv && Array.isArray(lv.stops)
      ? lv.stops.filter((st) => st.status === 'PENDING')
          .sort((a, b) => (a.stop_sequence || 0) - (b.stop_sequence || 0))[0] || null
      : null;
    const behind = lv ? Number(lv.running_behind_minutes || 0) : 0;
    return {
      driver_id: r.driver_id,
      driver_name: r.driver_name,
      work_state: r.work_state,
      working: r.working,
      /* The words a person reads, and for a driver who is out there the
         projection's own verdict is more useful than the state name. */
      says: r.working ? (behind > 0 ? 'Running behind' : 'On the road') : r.work_words,
      stops: r.stops,
      completed: r.completed,
      /* [{ load_index, wood_type, label }] — what the driver said at the barn; empty until he says it. */
      load_woods: woodsByRoute.get(r.route_id) || [],
      next_customer: nextStop ? nextStop.name : null,
      next_eta: nextStop ? (nextStop.projected_arrival || nextStop.planned_arrival || null) : null,
      /* Lateness only when it is worth acting on. A projection that is a
         couple of minutes off is not news. */
      late_minutes: behind >= 10 ? behind : 0,
      route_delivery: rc ? rc.state : null,
      needs_a_call: !!(rc && rc.needs_a_call),
      /* The only route-version fact that changes what Harlan does: a change was
         sent and this driver has not picked it up. */
      version_receipt: rc && rc.needs_a_call
        ? r.driver_name + ' has not got the new route yet. Ring him or text him.'
        : null
    };
  });

  const saturday = {
    date: satDate,
    stage,
    lifecycle,
    stage_label: stageLabel,
    stage_action: stageAction,
    orders: sOrders,
    /* WHAT DO I DO NOW? (5.0H.78) Answered by its own request, because it
       needs a solved route and this screen must not wait on the optimizer.
       See /api/operator/saturday-preflight. */
    preflight_available: sOrders > 0,
    /* Named for what they are. `orders` stays for every existing reader. */
    deliveries: sOrders,
    sales: Number((satOrders && satOrders.sales) || 0),
    make_goods: Number((satOrders && satOrders.make_goods) || 0),
    booked_cents: sCents,
    booked_display: '$' + (sCents / 100).toFixed(2),
    drivers_available: sAvail,
    routes: sRoutes,
    routes_approved: sApproved,
    stops: sStops,
    stops_done: sDone,
    owed_cents: sOwed,
    owed_display: '$' + (sOwed / 100).toFixed(2),
    /* The same answer in words, and what kind of open money it is (MB1). */
    money_open: sMoneyOpen,
    money_says: sMoney ? openMoneyWords(sMoney) : null,
    money_settled: !!(sMoney && sMoney.settled),
    money_unknown_deliveries: Number((sMoney && sMoney.unknown_collection_deliveries) || 0),
    /* Null when the day has not started or is already finished. */
    live_progress: live,
    /* WHAT EACH DRIVER IS DOING, IN ONE ROW EACH (5.0H.58, Phase 4).

       TODAY had the pieces and rendered none of them: the routes list, the
       live projection and the route-delivery receipt each lived somewhere
       else, so answering "what is Conrad doing" meant leaving this screen.

       Only what changes a decision goes in a row — the name, the truthful
       state, the next customer, lateness worth acting on, and the receipt
       when a driver has not picked up a change. */
    drivers: driverRows,
    /* ONE ROW PER DRIVER ON AN APPROVED ROUTE WHO HAS NOT LEFT (FR1): READY,
       NEEDS_PHONE, UPDATE_REQUIRED, ROUTE_STALE, OFFLINE_PACKET_INCOMPLETE or
       UNKNOWN, the three short facts behind it, and one action. Decided in
       _lib/phone-readiness.mjs, phoneStateForDriver. */
    phone_readiness: phoneRows,
    /* The one sentence at the top of a healthy running day. */
    on_track: driverRows.length > 0 && driverRows.every((d) => !d.late_minutes && !d.needs_a_call),
    /* ONE DAY CARD (OS1-C): the focus day's stage, concern and one action, for this viewer, and
       one quiet line for the other live day. `folded` counts the cards now under it. */
    cycle: day && day.cycle ? { ...day.cycle, folded: folded.length } : null,
    cycle_also: day ? day.also : null,
    /* What the also line opens when tapped (operator-walkthrough-fixes-1). */
    cycle_also_action: day ? (day.also_action || null) : null
  };

  /* The kept books summary is worked out (or brought up to date) beside the response, on the plain binding, for the next load. */
  if (booksRefresh && typeof context.waitUntil === 'function') {
    context.waitUntil(storeBooksSummary(rawDb, { today: businessToday() }).catch(() => null));
  }
  return ok({
    date,
    saturday,
    obligations: obligations.map((o) => ({
      id: o.id, type: o.type, entity_type: o.entity_type, entity_id: o.entity_id,
      urgency: o.urgency, summary: o.summary, detail: o.detail,
      created_at: o.created_at, due_at: o.due_at
    })),
    obligation_count: obligationTotal,
    obligations_returned: obligations.length,
    needs_you: shown,
    /* The few things that cannot wait for the list, counted once (OCP1). */
    urgent_count: shown.filter((n) => n.urgent).length,
    /* WHOSE SCREEN THIS IS, said out loud. A reader who does not know which
       identity asked cannot tell a quiet morning from a filtered one. */
    viewer_identity: identity,
    viewer_area_owner: identity === OWNERS.BRAY ? 'FINANCIAL_BACK_OFFICE + SYSTEM_MAINTENANCE + ASKS_AND_TEXTS'
      : (identity === OWNERS.LYLE ? 'OPERATIONS' : 'ALL'),
    other_owner: otherOwner,
    other_owner_count: viewAll ? owned.filter((n) => !isMine(n, identity)).length : forOther.length,
    view_all: viewAll,
    snoozed_count: snoozedHidden + snoozedObligations,
    /* Said out loud rather than quietly dropped: how many lower-ranked customer cards are
       standing behind a more important one about the same customer (CL1). */
    customer_cards_behind: hiddenByConcern,
    /* WHAT TODAY PUT AWAY (books-rhythm-1): folded into the books card, living on their own screens, or waiting behind
       "more". Counted, never dropped. */
    today_folded: presented.folded,
    today_limit: 10,
    other_owner_areas: [...new Set(forOther.map((n) => n.area))],
    needs_more: hidden,
    /* Per-band, so the screen can say which kind of thing is hidden rather than
       a single number that means nothing. */
    needs_more_approvals: hiddenApprovals,
    needs_more_reminders: hiddenReminders,
    needs_totals: {
      approvals: approvals.length,
      actionable: actionable.length,
      promises: promises.length,
      standing: standing.length,
      reminders: reminders.length
    },
    /* What the tab badge shows. One authority, so the badge, this field and
       the cards below it cannot disagree about the same morning. */
    action_count: actionCount,
    action_basis: 'Problems and approvals waiting on a person. Unpaid ' +
      'deliveries count once. Healthy states, reminders and normal progress ' +
      'count for nothing, and neither does a routine message about a delivery ' +
      'that is not coming up.',
    /* How many real records the badge deliberately does not count. */
    action_backlog_not_counted: backlogNotCounted,
    needs_count: needs.filter((n) => n.severity !== 'INFO').length,
    routes: dayRoutes,
    progress: {
      routes: dayRoutes.length,
      stops: dayRoutes.reduce((n, r) => n + r.stops, 0),
      completed: Number((money && money.completed) || 0)
    },
    /* WHAT THIS ANSWER COST (OCP1). Round trips are the cost that matters on D1; the number is
       here so production can be measured, and a regression is visible on the screen's own
       response rather than only in a profiler. */
    perf: {
      d1_round_trips: db.stats.trips,
      d1_statements: db.stats.statements,
      d1_batches: db.stats.batches,
      d1_batch_fallbacks: db.stats.fallbacks,
      server_ms: Date.now() - startedMs,
      present_ms: presentMs,
      ...(db.stats.trace ? { trace: db.stats.trace } : {})
    }
  });
});
