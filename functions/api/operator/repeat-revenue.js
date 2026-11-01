/* /api/operator/repeat-revenue — REORDER OPPORTUNITIES (Repeat Revenue 1 and 2).
 *
 * NOTHING HERE SENDS A TEXT. HSF drafts; the owner approves; a person (Bray) sends from their own
 * phone and says so with I SENT IT. There is no provider, no schedule and no automatic send.
 *
 *   GET                         the owner's approval queue (ELIGIBLE and APPROVED rows, ranked,
 *                               with the customer as "Mr. <last name>", last purchase month,
 *                               package, suggested package, the reason in words and the draft),
 *                               rows on HOLD, follow-ups due, what is coming up, why others are not
 *                               asked, and the season's measurement (counts and reorder revenue)
 *   GET ?view=measurement       the same measurement per opportunity (no names, no phones)
 *   POST { id, action }         APPROVE | SKIP (reason?) | HOLD | RELEASE
 *                               SENT             the approved initial ask was sent by hand
 *                               FOLLOW_UP_SENT   the one follow-up was sent by hand
 *                               REMINDER_SENT    the one friendly reminder was sent by hand (owner change 9)
 *                               REPLY (text, answer) | STOP (text?) | NOT_THIS_YEAR
 *                               NOT_NOW          passed over for today only (reorder-easy-1): out of today's
 *                                                reorder texts, back tomorrow; nothing else about the row changes
 *   POST { phone, action: 'STOP', text? }   record an opt-out for any number
 *
 * CADENCE: one initial ask, at most one follow-up (10 to 14 days after the ask) and at most one
 * friendly reminder (14 to 21 days after the follow-up) per phone per season, each only while there is
 * no reply and no order. The database holds the limit (one opportunity per phone and season; one
 * message row per idempotency key). The GET carries TODAY'S BATCH (owner change 9): every row has
 * in_batch, and `batch` says the owner's daily number, how many went today and how many wait. */

import { handler, ok, badRequest, notFound, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, dollarStringFromCents, audit } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { normalizePhone } from '../../_lib/canonical.mjs';
import {
  derive, rank, draftFor, followUpDraftFor, reminderDraftFor, nextMessage, whyWords, reasonWords, reorderGreeting, packageWords,
  suggestedPackage, lastPurchaseMonth, lastOrderMonth, metrics, measurement, funnelOf, seasonOf, optOutFrom, POLICY, HOLD,
  FOLLOW_UP_KEY, REMINDER_KEY, batchOf, readBatchSize, textedToday, notNowMark, notNowToday
} from '../../_lib/repeat-revenue.mjs';
import { loadTitleBook, titleForPerson } from '../../_lib/title-carryover.mjs';

const todayFor = (context, url) => {
  const asOf = url.searchParams.get('as_of');
  return asOf && testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : businessToday();
};

/* One opportunity with everything a draft needs. The name: the app's customer record when the
   anchor is a live app order, else the identity the owner confirmed (migration 0083). */
const ROW_SQL = `SELECT r.*, o.customer_name AS order_name, o.phone AS order_phone,
       o.archived_at AS order_archived_at, ci.canonical_name, ci.surname AS identity_surname, ci.surname_missing,
       f.occurred_at AS follow_up_at, m.occurred_at AS reminder_at
  FROM reorder_opportunities r
  LEFT JOIN orders o ON o.id = r.anchor_order_id
  LEFT JOIN customer_identities ci ON ci.phone_key = r.phone_key
  LEFT JOIN communication_events f ON f.idempotency_key = 'repeat:' || r.id || ':follow-up'
  LEFT JOIN communication_events m ON m.idempotency_key = 'repeat:' || r.id || ':reminder'`;

function shape(r) {
  const appName = r.order_name && !r.order_archived_at ? r.order_name : null;
  const fromIdentity = !appName && (r.canonical_name || r.identity_surname || Number(r.surname_missing || 0));
  return { ...r,
    customer_name: appName || r.canonical_name || r.order_name || null,
    name_from: appName ? 'APP' : fromIdentity ? 'IDENTITY' : 'ORDER',
    surname_missing: Number(r.surname_missing || 0),
    surname: Number(r.surname_missing || 0) ? null : (r.identity_surname || null),
    phone: r.order_phone || fmtPhone(r.phone_key),
    evidence_kinds: [r.evidence] };
}
/* THE CUSTOMER'S LATEST RECORDED TITLE (owner 2026-10-16, title-carryover.mjs): a reorder text greets with the
   Mr./Ms. recorded for this person (same phone, same first name) on any of their orders or through their
   confirmed identity, the most recent one, the Operator's latest edit winning. Nothing recorded: no title, and
   the canonical greeting decides as before. One read of the titles for the whole list. */
async function withRecordedTitles(db, rows) {
  if (!rows.length) return rows;
  const book = await loadTitleBook(db);
  return rows.map((r) => ({ ...r,
    title: titleForPerson(book, { phone: r.phone_key, customer_name: r.customer_name }).latest }));
}
const fmtPhone = (k) => (k && k.length === 10 ? '(' + k.slice(0, 3) + ') ' + k.slice(3, 6) + '-' + k.slice(6) : k || null);

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const today = todayFor(context, url);
  if (url.searchParams.get('view') === 'measurement') {
    await derive(db, today);
    const season = seasonOf(today);
    const rows = await measurement(db, season);
    return ok({ today, season, funnel: funnelOf(rows), opportunities: rows });
  }
  return ok(await reorderView(db, actor, today));
});

/* THE REORDER QUEUE AS DATA (customer-messaging-1). The same view this endpoint has always served,
   exported so the shared customer-messaging queue (/api/operator/messages) reads reorder messages
   from exactly here and the two can never disagree. `withMetrics: false` skips the season funnel,
   which the messaging queue does not show. */
export async function reorderView(db, actor, today, { withMetrics = true } = {}) {
  const judged = await derive(db, today);
  const season = seasonOf(today);
  const byPhone = new Map(judged.map((j) => [j.phone_key, j]));
  const [{ results: raw = [] }, size, texted] = await Promise.all([
    db.prepare(ROW_SQL +
      ` WHERE r.season = ? AND r.data_mode = 'PRODUCTION' AND r.state IN ('ELIGIBLE','APPROVED','SENT_MANUALLY')`).bind(season).all(),
    readBatchSize(db), textedToday(db, today)]);
  const rows = (await withRecordedTitles(db, raw.map(shape))).map((s) => {
    const j = byPhone.get(s.phone_key);
    /* Today's judgement carries every kind of evidence, the dates and the priority for the words. */
    return j ? { ...s, evidence_kinds: j.evidence_kinds, anniversary_date: s.anniversary_date || j.anniversary_date,
      last_order_date: j.last_order_date, last_delivered_date: j.last_delivered_date, past_orders: j.past_orders,
      /* THIS SEASON (reorder-easy-1): Lyle's Reorder texts never show a customer who ordered this season; the month of
         a this-season delivery also reaches the ELAPSED words ("Hope the wood from October..."). */
      ordered_this_season: !!j.ordered_this_season, canceled_this_season: !!j.canceled_this_season,
      season_delivered_date: j.season_delivered_date || null,
      priority: j.priority, current_reason: j.state === 'SUPPRESSED' ? j.suppress_reason : null } : s;
  });
  const item = (r) => {
    const d = draftFor(r, actor), g = reorderGreeting(r);
    return {
      id: r.id, state: r.state, on_hold: r.blocker === HOLD, evidence: r.evidence, evidence_kinds: r.evidence_kinds,
      customer: g ? g.who : null, customer_name: r.customer_name, phone: r.phone, phone_key: r.phone_key,
      trigger_model: r.trigger_model, last_purchase_month: lastPurchaseMonth(r), last_order_month: lastOrderMonth(r),
      last_package: r.last_package, package: packageWords(r.last_package),
      suggested_package: suggestedPackage(r) ? packageWords(suggestedPackage(r)) : null,
      suggested_package_words: suggestedPackage(r) ? packageWords(suggestedPackage(r)) + ' (same as last time)'
        : 'Ask which size (last package not recorded)',
      last_paid_date: r.last_paid_date, last_amount_display: dollarStringFromCents(r.last_amount_cents || 0),
      reason: reasonWords(r), why: whyWords(r), window_closes_on: r.window_closes_on,
      eligible_on: r.eligible_on || null, approved_by: r.approved_by || null, approved_at: r.approved_at || null,
      anchor_order_id: r.anchor_order_id || null, priority: r.priority || null, sendable: d.ok,
      last_order_date: r.last_order_date || r.last_paid_date || null, ordered_this_season: !!r.ordered_this_season,
      canceled_this_season: !!r.canceled_this_season,
      draft: d.ok ? d.text : null, blocker: d.ok ? null : d.words
    };
  };
  /* NOBODY IS TEXTED TWICE IN A DAY (owner change 9): a phone that got a reorder text or any other
     customer text today is not offered another today. It comes back tomorrow. */
  /* NOT NOW (reorder-easy-1): passed over today, offered again tomorrow. */
  const offered = (r) => !texted.phones.has(r.phone_key) && !notNowToday(r, today);
  const live = rows.filter((r) => r.state === 'ELIGIBLE' || r.state === 'APPROVED');
  const asks = rank(live.filter((r) => r.blocker !== HOLD && offered(r)).map(item));
  const held = rank(live.filter((r) => r.blocker === HOLD).map(item));
  const touches = [];
  const waitingList = [];
  let waiting = 0;
  for (const r of rows.filter((x) => x.state === 'SENT_MANUALLY')) {
    const next = nextMessage(r, today);
    if ((next.kind === 'FOLLOW_UP' || next.kind === 'REMINDER') && offered(r)) {
      const d = next.kind === 'REMINDER' ? reminderDraftFor(r, actor) : followUpDraftFor(r, actor), g = reorderGreeting(r);
      touches.push({ id: r.id, touch: next.kind, customer: g ? g.who : null, customer_name: r.customer_name, phone: r.phone,
        phone_key: r.phone_key, anchor_order_id: r.anchor_order_id || null, trigger_model: r.trigger_model,
        sent_at: r.sent_at, sent_by: r.sent_by || null, follow_up_at: r.follow_up_at || null,
        opens_on: next.opens_on || null, closes_on: next.closes_on,
        last_purchase_month: lastPurchaseMonth(r), last_order_month: lastOrderMonth(r), package: packageWords(r.last_package),
        last_order_date: r.last_order_date || r.last_paid_date || null, ordered_this_season: !!r.ordered_this_season,
      canceled_this_season: !!r.canceled_this_season,
        draft: d.ok ? d.text : null, blocker: d.ok ? null : d.words });
    } else if (!r.response && !r.converted_order_id) {
      waiting++;
      /* TEXTED, NO ANSWER RECORDED (reorder-easy-1, audit 10/31: customers who answered "no" or "not this year" were never
         recorded). Lyle records the answer from Reorder texts; a recorded answer ends the texts for the season. */
      const g = reorderGreeting(r);
      waitingList.push({ id: r.id, customer: g ? g.who : null, customer_name: r.customer_name, phone: r.phone,
        anchor_order_id: r.anchor_order_id || null, sent_at: r.sent_at, follow_up_at: r.follow_up_at || null,
        reminder_at: r.reminder_at || null, ordered_this_season: !!r.ordered_this_season });
    }
  }
  /* TODAY'S BATCH: due follow-ups and reminders first, then the best new asks, up to the owner's
     daily number less every reorder text already marked sent today. The rest wait behind MORE. */
  const batch = batchOf(touches, asks, size, texted.reorder_sent);
  const suppressed = {};
  for (const j of judged) if (j.state === 'SUPPRESSED') suppressed[j.suppress_reason] = (suppressed[j.suppress_reason] || 0) + 1;
  const later = (r) => notNowToday(r, today) && !texted.phones.has(r.phone_key);
  const notNow = live.filter((r) => r.blocker !== HOLD && later(r)).length + rows.filter((r) => r.state === 'SENT_MANUALLY' && later(r)).length;
  const textedOut = live.filter((r) => r.blocker !== HOLD && !offered(r)).length +
    rows.filter((r) => r.state === 'SENT_MANUALLY' && !offered(r)).length - notNow;
  if (textedOut) suppressed.TEXTED_TODAY = textedOut;
  if (notNow) suppressed.NOT_NOW_TODAY = notNow;
  return {
    today, season, count: batch.asks.length, opportunities: batch.asks, on_hold: held,
    follow_ups: batch.touches, waiting_on_reply: waiting,
    waiting_list: waitingList.sort((a, b) => String(b.sent_at || '').localeCompare(String(a.sent_at || ''))),
    batch: { size: batch.size, sent_today: batch.sent_today, open: batch.open, in_batch: batch.in_batch, rest: batch.rest,
      setting: 'operator_settings reorder.daily_batch (' + POLICY.daily_batch_range[0] + ' to ' + POLICY.daily_batch_range[1] + ')' },
    not_asked: suppressed,
    contacts: judged.length,
    metrics: withMetrics ? await metrics(db, season) : null,
    policy: { timing: POLICY.timing_mode, offer: POLICY.offer, approval: 'OWNER APPROVES EACH DRAFT',
      cadence: 'one ask, at most one follow-up ' + POLICY.follow_up_after_days + ' to ' + POLICY.follow_up_until_days +
        ' days later, and at most one friendly reminder ' + POLICY.reminder_after_days + ' to ' + POLICY.reminder_until_days +
        ' days after that, per season',
      sending: 'MANUAL: nothing is sent by HSF' }
  };
}

async function recordOptOut(db, phoneKey, found, text, actorId, sourceComm) {
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO contact_consent_events (id, phone_key, scope, action, method, evidence_text, source_comm_id,
       recorded_by, occurred_at, recorded_at, data_mode) VALUES (?,?,?,?,?,?,?,?,?,?, 'PRODUCTION')`
  ).bind(newId('cns'), phoneKey, found.scope, found.wrong_number ? 'WRONG_NUMBER' : 'OPT_OUT',
    found.method, text || null, sourceComm || null, actorId, ts, ts).run();
}

const words = (state) => String(state || '').toLowerCase().replace(/_/g, ' ');

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  const url = new URL(context.request.url);
  const today = todayFor(context, url);
  const action = String(body.action || '').toUpperCase();
  const who = (actor && actor.identity) || 'OPERATOR';
  const ts = nowIso();
  const note = (entityId, act, before, after) => audit(db, { actorType: 'OPERATOR', actorId: who, action: act,
    entityType: 'reorder_opportunity', entityId, before, after });

  if (!body.id && body.phone && action === 'STOP') {
    const pk = normalizePhone(body.phone);
    if (pk.length !== 10) return badRequest('That is not a 10-digit phone number.');
    await recordOptOut(db, pk, optOutFrom(body.text) || { scope: 'ALL_TEXT', method: 'OPERATOR_TAP' }, body.text, who);
    await db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = 'OPTED_OUT', updated_at = ?
                       WHERE phone_key = ? AND state IN ('ELIGIBLE','DRAFTED','APPROVED')`).bind(ts, pk).run();
    return ok({ opted_out: true, note: 'This number will not be offered for reorder texts again.' });
  }

  const found = await db.prepare(ROW_SQL + ' WHERE r.id = ?').bind(String(body.id || '')).first();
  if (!found) return notFound('No such reorder opportunity.');
  const [row] = await withRecordedTitles(db, [shape(found)]);
  const unsent = !row.sent_at && (row.state === 'ELIGIBLE' || row.state === 'APPROVED');

  /* THE OWNER'S DECISION. Nothing here sends; APPROVE only lets I SENT IT be recorded. */
  if (action === 'APPROVE') {
    if (row.state === 'APPROVED' && row.blocker !== HOLD) return ok({ id: row.id, already: true, note: 'Already approved.' });
    if (!unsent) return badRequest('This one is ' + words(row.state) + ', not waiting for approval.');
    const d = draftFor(row, actor);
    if (!d.ok) return badRequest(d.words + ': add their last name before approving.');
    await db.prepare(`UPDATE reorder_opportunities SET state = 'APPROVED', blocker = NULL, approved_at = ?, approved_by = ?,
                        updated_at = ? WHERE id = ? AND state IN ('ELIGIBLE','APPROVED') AND sent_at IS NULL`)
      .bind(ts, who, ts, row.id).run();
    await note(row.id, 'REORDER_APPROVED', { state: row.state }, { state: 'APPROVED' });
    return ok({ id: row.id, approved: true, note: 'Approved. Copy the text, send it from your phone, then tap I SENT IT.' });
  }
  /* NOT NOW (reorder-easy-1, Lyle's Reorder texts): passed over for today. Nothing is sent and nothing about the row
     changes but the mark, which names the day, so tomorrow it is offered again by itself. A row that is not waiting on a
     text (sent with nothing due, skipped, suppressed) has nothing to pass over. */
  if (action === 'NOT_NOW') {
    const judged = row.sent_at ? await derive(db, today) : null;
    const j = judged && judged.find((x) => x.phone_key === row.phone_key);
    const due = row.sent_at
      ? ['FOLLOW_UP', 'REMINDER'].includes(nextMessage({ ...row, current_reason: j && j.state === 'SUPPRESSED' ? j.suppress_reason : null }, today).kind)
      : unsent;
    if (!due) return badRequest('This one is ' + words(row.state) + ', not waiting for a text.');
    if (row.blocker === HOLD) return badRequest('This one is on hold. Release it first.');
    if (notNowToday(row, today)) return ok({ id: row.id, already: true, note: 'Already passed over for today.' });
    await db.prepare(`UPDATE reorder_opportunities SET blocker = ?, updated_at = ? WHERE id = ?`).bind(notNowMark(today), ts, row.id).run();
    await note(row.id, 'REORDER_NOT_NOW', { blocker: row.blocker || null }, { blocker: notNowMark(today) });
    return ok({ id: row.id, not_now: true, note: 'Not today. They come back tomorrow. Nothing was sent.' });
  }
  if (action === 'HOLD' || action === 'RELEASE') {
    /* RELEASE also clears an owner hold on a row the rules now suppress (reorder-season-1): releasing it never makes it
       askable, the suppression still decides, and when it clears the row is not stuck behind an old hold. */
    const releasable = action === 'RELEASE' && !row.sent_at && row.state === 'SUPPRESSED' && row.blocker === HOLD;
    if (!unsent && !releasable) return badRequest('This one is ' + words(row.state) + ', not waiting for approval.');
    const hold = action === 'HOLD';
    await db.prepare(`UPDATE reorder_opportunities SET blocker = ?, updated_at = ? WHERE id = ? AND sent_at IS NULL`)
      .bind(hold ? HOLD : null, ts, row.id).run();
    await note(row.id, hold ? 'REORDER_HELD' : 'REORDER_RELEASED', { blocker: row.blocker }, { blocker: hold ? HOLD : null });
    return ok({ id: row.id, on_hold: hold, note: hold ? 'On hold. It stays out of the queue until you release it.' : 'Back in the queue.' });
  }
  if (action === 'SKIP' || (action === 'NOT_THIS_YEAR' && !row.sent_at)) {
    if (!unsent) return badRequest('This one is ' + words(row.state) + ', not waiting for approval.');
    await db.prepare(`UPDATE reorder_opportunities SET state = 'SKIPPED', updated_at = ? WHERE id = ?`).bind(ts, row.id).run();
    await note(row.id, 'REORDER_SKIPPED', { state: row.state }, { state: 'SKIPPED', reason: String(body.reason || '').slice(0, 200) || null });
    return ok({ id: row.id, skipped: true, note: 'Skipped for this season. Nothing was sent.' });
  }

  if (action === 'SENT') {
    if (row.sent_at) return ok({ id: row.id, already: true, note: 'Already marked sent. Nothing was recorded twice.' });
    if (row.state !== 'APPROVED') {
      return badRequest(row.state === 'ELIGIBLE' ? 'Approve this one first.' : 'This one is ' + words(row.state) + ', not waiting to be sent.');
    }
    const d = draftFor(row, actor);
    if (!d.ok) return badRequest(d.words);
    const commId = newId('com');
    await db.batch([
      db.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status,
                    occurred_at, created_at, idempotency_key)
                  VALUES (?, ?, 'REORDER_ASK_SENT', 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`)
        .bind(commId, row.anchor_order_id, String(body.text || d.text), who, ts, ts, 'repeat:' + row.id),
      db.prepare(`UPDATE reorder_opportunities SET state = 'SENT_MANUALLY', sent_at = ?, sent_by = ?, sent_comm_id = ?,
                    offer_code = NULL, discount_used_cents = 0, updated_at = ? WHERE id = ?`)
        .bind(ts, who, commId, ts, row.id)
    ]);
    await note(row.id, 'REORDER_ASK_SENT', null, { sent_at: ts, comm_id: commId });
    return ok({ id: row.id, sent: true, note: 'Marked sent. If they order in the next 45 days it counts as a reorder.' });
  }

  if (action === 'FOLLOW_UP_SENT') {
    const judged = await derive(db, today);
    const j = judged.find((x) => x.phone_key === row.phone_key);
    const next = nextMessage({ ...row, current_reason: j && j.state === 'SUPPRESSED' ? j.suppress_reason : null }, today);
    if (row.follow_up_at || next.why === 'LIMIT_REACHED') {
      return ok({ id: row.id, already: true, note: 'The follow-up is already recorded.' });
    }
    if (next.kind !== 'FOLLOW_UP') {
      const why = { NOT_YET: 'The follow-up opens on ' + next.opens_on + '.', REPLIED: 'They already replied.',
        ORDERED: 'They already ordered.', FOLLOW_UP_WINDOW_PASSED: 'The follow-up window has passed; no more texts this season.' };
      return badRequest(why[next.why] || 'No follow-up for this one (' + words(next.why) + ').');
    }
    const d = followUpDraftFor(row, actor);
    if (!d.ok) return badRequest(d.words);
    const commId = newId('com');
    const res = await db.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status,
                    occurred_at, created_at, idempotency_key)
                  VALUES (?, ?, 'REORDER_FOLLOW_UP_SENT', 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)
                  ON CONFLICT DO NOTHING`)
      .bind(commId, row.anchor_order_id, String(body.text || d.text), who, ts, ts, FOLLOW_UP_KEY(row.id)).run();
    if (!(res.meta && res.meta.changes)) return ok({ id: row.id, already: true, note: 'The follow-up is already recorded.' });
    await db.prepare(`UPDATE reorder_opportunities SET updated_at = ? WHERE id = ?`).bind(ts, row.id).run();
    await note(row.id, 'REORDER_FOLLOW_UP_SENT', null, { sent_at: ts, comm_id: commId });
    return ok({ id: row.id, follow_up_sent: true, note: 'Follow-up marked sent. One friendly reminder may follow in about two weeks if they do not answer.' });
  }

  /* THE ONE FRIENDLY REMINDER (owner change 9): 14 to 21 days after the follow-up, no reply, no
     order, nothing in the way. Its own idempotency key, so a fourth text can never be recorded. */
  if (action === 'REMINDER_SENT') {
    const judged = await derive(db, today);
    const j = judged.find((x) => x.phone_key === row.phone_key);
    const next = nextMessage({ ...row, current_reason: j && j.state === 'SUPPRESSED' ? j.suppress_reason : null }, today);
    if (row.reminder_at || next.why === 'LIMIT_REACHED') {
      return ok({ id: row.id, already: true, note: 'The reminder is already recorded. Three texts a season is the limit.' });
    }
    if (next.kind !== 'REMINDER') {
      const why = { NOT_YET: next.opens_on ? 'The reminder opens on ' + next.opens_on + '.' : 'Not yet.', REPLIED: 'They already replied.',
        ORDERED: 'They already ordered.', REMINDER_WINDOW_PASSED: 'The reminder window has passed; no more texts this season.' };
      return badRequest(why[next.why] || 'No reminder for this one (' + words(next.why) + ').');
    }
    const d = reminderDraftFor(row, actor);
    if (!d.ok) return badRequest(d.words);
    const commId = newId('com');
    const res = await db.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status,
                    occurred_at, created_at, idempotency_key)
                  VALUES (?, ?, 'REORDER_REMINDER_SENT', 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)
                  ON CONFLICT DO NOTHING`)
      .bind(commId, row.anchor_order_id, String(body.text || d.text), who, ts, ts, REMINDER_KEY(row.id)).run();
    if (!(res.meta && res.meta.changes)) return ok({ id: row.id, already: true, note: 'The reminder is already recorded.' });
    await db.prepare(`UPDATE reorder_opportunities SET updated_at = ? WHERE id = ?`).bind(ts, row.id).run();
    await note(row.id, 'REORDER_REMINDER_SENT', null, { sent_at: ts, comm_id: commId });
    return ok({ id: row.id, reminder_sent: true, note: 'Reminder marked sent. That is the last text for this season.' });
  }

  if (action === 'NOT_THIS_YEAR') {
    await db.prepare(`UPDATE reorder_opportunities SET state = 'SKIPPED', response = COALESCE(response, 'NOT_NOW'),
                        response_at = COALESCE(response_at, ?), updated_at = ? WHERE id = ?`).bind(ts, ts, row.id).run();
    return ok({ id: row.id, skipped: true, note: 'Not this season. They will not be offered again until next season.' });
  }

  if (action === 'REPLY' || action === 'STOP') {
    const text = String(body.text || '').trim();
    const stop = action === 'STOP' ? (optOutFrom(text) || { scope: 'ALL_TEXT', method: 'OPERATOR_TAP' }) : optOutFrom(text);
    if (stop) {
      await recordOptOut(db, row.phone_key, stop, text, who, row.sent_comm_id);
      await db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = ?, response = ?,
                          response_text = ?, response_at = ?, updated_at = ? WHERE id = ?`)
        .bind(stop.wrong_number ? 'WRONG_NUMBER' : 'OPTED_OUT', stop.wrong_number ? 'WRONG_NUMBER' : 'STOP',
          text || null, ts, ts, row.id).run();
      return ok({ id: row.id, opted_out: true,
        note: 'Recorded. This number will not be offered for reorder texts again.' });
    }
    const answer = ['YES_ORDER', 'NOT_NOW', 'OTHER', 'NO_REPLY'].includes(String(body.answer || '').toUpperCase())
      ? String(body.answer).toUpperCase() : 'OTHER';
    await db.prepare(`UPDATE reorder_opportunities SET response = ?, response_text = ?, response_at = ?, updated_at = ?,
                        state = CASE WHEN ? = 'NOT_NOW' THEN 'SKIPPED' ELSE state END WHERE id = ?`)
      .bind(answer, text || null, ts, ts, answer, row.id).run();
    return ok({ id: row.id, response: answer });
  }
  return badRequest('action must be APPROVE, SKIP, HOLD, RELEASE, NOT_NOW, SENT, FOLLOW_UP_SENT, REMINDER_SENT, REPLY, STOP or NOT_THIS_YEAR');
});
