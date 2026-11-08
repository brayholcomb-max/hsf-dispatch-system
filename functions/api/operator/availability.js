/* /api/operator/availability — the group-chat workflow, recorded.

     GET  ?date=YYYY-MM-DD  → each driver's state + the copy-paste group message
     POST { date, driver_id, response: YES|NO }        → record an answer
     POST { ..., response: 'YES', must_be_done_by: '16:00' }
            → a YES with a hard finish the planner must honour
     POST { date, driver_id, alt_start, alt_end }      → propose a different window
     POST { date, driver_id, accept_alt: true }        → the driver accepted it
     POST { date, requested_start, estimated_end, scope: PREFERRED|ALL }
            → record who has been asked. SENDS NOTHING.

   The end time is an ESTIMATE. A normal overrun (7:00 becoming 7:20) is fine and
   is not treated as a broken commitment. An operator-proposed alternate window
   stays PROPOSED until the driver actually accepts — never assumed. */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { refreshStaffingInBackground } from '../../_lib/staffing-refresh.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { availabilityMessage, alternateWindowMessage } from '../../_lib/recommend.mjs';
import { canonicalOf, stateOfRow, windowOfRow, auditFor, savedAsWords, SOURCES, STORED, setEndMeasure } from '../../_lib/availability-state.mjs';

import { repairInBackground } from '../../_lib/route-repair-auto.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function dayLabel(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return isNaN(d.getTime()) ? iso : DAY_NAMES[d.getUTCDay()];
}
function pretty(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return hhmm || '';
  let h = Number(m[1]); const ap = h >= 12 ? 'PM' : 'AM';
  if (h === 0) h = 12; else if (h > 12) h -= 12;
  return h + ':' + m[2] + ' ' + ap;
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');

  const { results = [] } = await db.prepare(
    `SELECT d.id AS driver_id, d.display_name, d.driver_tier, d.training_status,
            d.preferred_group, d.role,
            a.id AS availability_id, a.requested_start, a.estimated_end, a.response,
            a.responded_at, a.updated_at AS asked_at, a.source, a.note,
            /* A HARD FINISH THE OPERATOR CAN SEE (LC1). Honoured by the planner since 0038 and
               written since 5.0H.75 — and this screen, the one place a person looks to find out
               what a driver said, never selected it. So "Warrick can only work until two" was a
               deadline the plan obeyed and the roster could not show. The soft level is here for
               the same reason: it is the difference between "could work" and "not sure", and it
               was equally invisible. (No backticks in this comment: it is inside a template
               literal, and one would end the SQL string.) */
            a.end_is_hard, a.soft_level, a.end_basis, a.commit_offer_id, a.end_measure,
            a.asked_at AS audit_asked_at, a.response_text, a.response_source, a.override, a.override_reason,
            a.alt_start, a.alt_end, a.alt_status
       FROM drivers d
       LEFT JOIN driver_availability a ON a.driver_id = d.id AND a.delivery_date = ?
      WHERE d.active = 1
      ORDER BY d.driver_tier, d.display_name`
  ).bind(date).all();

  const anyAsked = results.find((r) => r.requested_start);
  const start = (anyAsked && anyAsked.requested_start) || '08:00';
  const end = (anyAsked && anyAsked.estimated_end) || '15:00';

  /* The staged state, computed once here so the screen does not have to invent
     a timer of its own. */
  const drives = (r) => {
    const role = String(r.role || '').toUpperCase();
    return role === '' || role === 'DRIVER' || role === 'BOTH';
  };
  const drivers = results.filter(drives);
  const waiting = drivers.filter((r) => r.response === 'PENDING');
  const yes = drivers.filter((r) => r.response === 'YES');
  const no = drivers.filter((r) => r.response === 'NO');
  const notAsked = drivers.filter((r) => !r.response || r.response === 'NOT_ASKED');
  const preferredNotAsked = notAsked.filter((r) => r.preferred_group);
  const othersNotAsked = notAsked.filter((r) => !r.preferred_group);

  const askedAt = drivers
    .map((r) => r.asked_at)
    .filter(Boolean)
    .sort()[0] || null;

  /* Thirty minutes is the business rule: ask the preferred group, give them a
     real chance to answer, widen only if coverage is still short. */
  const WIDEN_AFTER_MINUTES = 30;
  let widenAt = null;
  if (askedAt) widenAt = new Date(new Date(askedAt).getTime() + WIDEN_AFTER_MINUTES * 60000).toISOString();

  const stage = waiting.length === 0 && yes.length === 0 && no.length === 0
    ? 'NOT_STARTED'
    : (othersNotAsked.length > 0 ? 'PREFERRED_ASKED' : 'EVERYONE_ASKED');

  return ok({
    delivery_date: date,
    stage,
    counts: {
      waiting_for_reply: waiting.length,
      available: yes.length,
      not_available: no.length,
      not_asked: notAsked.length,
      preferred_not_asked: preferredNotAsked.length,
      others_not_asked: othersNotAsked.length
    },
    asked_at: askedAt,
    widen_after: widenAt,
    widen_would_ask: othersNotAsked.length,
    proposed_start: start,
    estimated_end: end,
    /* Repeated in the payload because the single most important fact about this
       screen is that it does not send anything. */
    sends_message: false,
    group_message: availabilityMessage({
      dayLabel: dayLabel(date), startTime: pretty(start), estimatedEnd: pretty(end)
    }),
    note_for_operator: 'The end time is an estimate. A normal overrun of ~20 minutes is fine — it is not a broken promise.',
    preferred_group_window_minutes: 30,
    /* Stored values stay as they are; the screen shows words a person uses. */
    response_labels: {
      NOT_ASKED: 'NOT ASKED',
      PENDING: 'WAITING FOR REPLY',
      YES: 'AVAILABLE',
      NO: 'NOT AVAILABLE',
      ALT_PROPOSED: 'ALTERNATE TIME PROPOSED'
    },
    drivers: results.map((r) => ({
      ...r,
      /* THE CONTRACT for this driver and this day (availability-state.mjs). */
      availability: canonicalOf(r.availability_id ? { ...r, asked_at: r.audit_asked_at } : null),
      response: r.response || 'NOT_ASKED',
      alternate_message: (r.alt_start && r.alt_end)
        ? alternateWindowMessage({ startTime: pretty(r.alt_start), estimatedEnd: pretty(r.alt_end) })
        : null
    })),
    accepted: results.filter((r) => r.response === 'YES').length,
    pending: results.filter((r) => r.response === 'PENDING').length,
    declined: results.filter((r) => r.response === 'NO').length
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const date = String(body.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const ts = nowIso();

  async function upsert(driverId, fields) {
    const existing = await db.prepare(
      `SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`
    ).bind(date, driverId).first();
    if (!existing) {
      await db.prepare(
        `INSERT INTO driver_availability
           (id, driver_id, delivery_date, requested_start, estimated_end, end_is_hard,
            response, responded_at,
            source, note, alt_start, alt_end, alt_status, alt_proposed_at, end_basis, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(newId('avl'), driverId, date,
        fields.requested_start || null, fields.estimated_end || null,
        /* 5.0H.75: the column has existed since 0038 and the optimizer has
           always honoured it. Nothing ever wrote it, so no driver could say
           "yes, but I have to be done by four". */
        fields.end_is_hard ? 1 : 0,
        fields.response || 'PENDING', fields.responded_at || null,
        fields.source || 'GROUP_CHAT', fields.note || null,
        fields.alt_start || null, fields.alt_end || null,
        fields.alt_status || null, fields.alt_proposed_at || null,
        fields.estimated_end ? (fields.end_basis || null) : null, ts, ts).run();
      return;
    }
    const merged = {
      requested_start: fields.requested_start !== undefined ? fields.requested_start : existing.requested_start,
      estimated_end: fields.estimated_end !== undefined ? fields.estimated_end : existing.estimated_end,
      /* A KNOWN HARD END IS NEVER ERASED BY A WRITE THAT DID NOT MENTION IT.
         Every other field here follows the same rule, and this one matters
         more than most: silently forgetting that a driver has to be home by
         four is how a route gets sent that he cannot finish. */
      end_is_hard: fields.end_is_hard !== undefined
        ? (fields.end_is_hard ? 1 : 0) : (existing.end_is_hard ? 1 : 0),
      response: fields.response !== undefined ? fields.response : existing.response,
      responded_at: fields.responded_at !== undefined ? fields.responded_at : existing.responded_at,
      source: fields.source !== undefined ? fields.source : existing.source,
      note: fields.note !== undefined ? fields.note : existing.note,
      alt_start: fields.alt_start !== undefined ? fields.alt_start : existing.alt_start,
      alt_end: fields.alt_end !== undefined ? fields.alt_end : existing.alt_end,
      alt_status: fields.alt_status !== undefined ? fields.alt_status : existing.alt_status,
      alt_proposed_at: fields.alt_proposed_at !== undefined ? fields.alt_proposed_at : existing.alt_proposed_at,
      /* WHO GAVE THE FINISH (ST1, 0079). Follows the end: a write that sets an end says whose it is;
         a write that does not touch the end leaves both alone; no end, no basis. */
      end_basis: fields.estimated_end !== undefined
        ? (fields.estimated_end ? (fields.end_basis || null) : null)
        : (existing.estimated_end ? (existing.end_basis || null) : null)
    };
    await db.prepare(
      `UPDATE driver_availability
          SET requested_start = ?, estimated_end = ?, end_is_hard = ?, response = ?,
              responded_at = ?,
              source = ?, note = ?, alt_start = ?, alt_end = ?, alt_status = ?,
              alt_proposed_at = ?, end_basis = ?, updated_at = ?
        WHERE id = ?`
    ).bind(merged.requested_start, merged.estimated_end, merged.end_is_hard,
      merged.response, merged.responded_at,
      merged.source, merged.note, merged.alt_start, merged.alt_end, merged.alt_status,
      merged.alt_proposed_at, merged.end_basis, ts, existing.id).run();
  }

  /* RECORDING WHO HAS BEEN ASKED. This sends nothing.

     5.0H.2: the old single action marked EVERY active driver as pending on the
     first tap, under a button that said "OPEN THE ROUND". Two problems with
     that. It skipped the staged outreach the business actually uses — ask the
     preferred drivers, give them half an hour, widen only if coverage is still
     short — and the wording did not tell the owner what the tap would do.

     Now there are two explicit steps: `scope: 'PREFERRED'` (the default) and
     `scope: 'ALL'`, which is a separate deliberate choice. Neither sends a
     message; the Operator copies the text and sends it themselves. */
  if (body.ask_all || body.scope) {
    /* `ask_all: true` is the old shape and it always meant EVERYONE. Quietly
       re-reading it as "the preferred group" would have changed what an
       existing caller does without that caller changing a line — the sort of
       silent narrowing that shows up as three drivers who were never asked.
       The legacy flag keeps its old meaning; `scope` is the new explicit one. */
    const scope = String(body.scope || (body.ask_all ? 'ALL' : '')).toUpperCase();
    if (['PREFERRED', 'ALL'].indexOf(scope) === -1) {
      return badRequest('scope must be PREFERRED or ALL');
    }

    /* A TYPO MUST NOT OPEN A ROUND NOBODY WILL EVER SEE (LC1.1).
     *
     * Production carries eighteen PENDING rows on 2027-09-16 — a Thursday, three hundred and
     * fifty-eight days after they were created, one day before the same eighteen drivers were
     * asked again about the real Saturday. Somebody typed the wrong year. Nothing refused it,
     * nothing surfaced it, and nothing will ever clear it: every screen looks at days HSF is
     * working, and that day is not one, so the rows are invisible for ever.
     *
     * The discriminator is the horizon, not the weekday. HSF plans three weeks out; a round
     * opened for a day a year away is not an early ask, it is a mistake. Ninety days is
     * deliberately generous — four times the planning horizon — so asking early is never
     * inconvenienced and a wrong year is always caught.
     *
     * ONLY THE BULK ASK. Recording what one named driver said is a deliberate act about a
     * person; this is the action that writes a row for the whole roster at once, and it is the
     * one that went wrong. An override exists because a genuinely unusual day is a real thing,
     * and it has to be typed on purpose. */
    const ASK_HORIZON_DAYS = 90;
    const daysOut = Math.round(
      (Date.parse(date + 'T12:00:00Z') - Date.parse(businessToday() + 'T12:00:00Z')) / 86400000);
    if (!body.confirm_unusual_day && (daysOut < 0 || daysOut > ASK_HORIZON_DAYS)) {
      return badRequest(
        daysOut < 0
          ? 'That day has already gone. Check the date before opening a round.'
          : 'That is ' + daysOut + ' days away, and HSF plans about three weeks ahead. ' +
            'Check the year before opening a round for the whole roster.',
        { field: 'date', entered: date, days_out: daysOut,
          horizon_days: ASK_HORIZON_DAYS, override: 'confirm_unusual_day' });
    }

    /* Splitters are never asked to drive. */
    const whereRole = `(role IS NULL OR role IN ('DRIVER', 'BOTH'))`;
    const sql = scope === 'PREFERRED'
      ? `SELECT id FROM drivers WHERE active = 1 AND preferred_group = 1 AND ${whereRole}`
      : `SELECT id FROM drivers WHERE active = 1 AND ${whereRole}`;
    const { results: drivers = [] } = await db.prepare(sql).all();

    /* Already-answered drivers are left completely alone: widening must not
       wipe a YES or a NO somebody already gave. */
    const { results: existingRows = [] } = await db.prepare(
      `SELECT driver_id, response FROM driver_availability WHERE delivery_date = ?`
    ).bind(date).all();
    const answered = new Set(existingRows
      .filter((r) => r.response === 'YES' || r.response === 'NO' || r.response === 'MAYBE')
      .map((r) => r.driver_id));

    let changed = 0, leftAlone = 0;
    for (const d of drivers) {
      if (answered.has(d.id)) { leftAlone++; continue; }
      await upsert(d.id, {
        requested_start: body.requested_start || '08:00',
        estimated_end: body.estimated_end || '15:00',
        /* HSF's proposed day for the group message — never the driver's statement (ST1). */
        end_basis: null,
        response: 'PENDING', source: body.source || 'GROUP_CHAT'
      });
      /* The owner recorded that the round went out: that is when these drivers were asked. */
      await db.prepare(`UPDATE driver_availability SET asked_at = ? WHERE delivery_date = ? AND driver_id = ?`)
        .bind(ts, date, d.id).run();
      changed++;
    }

    await audit(db, {
      actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator',
      action: scope === 'ALL' ? 'AVAILABILITY_WIDENED' : 'AVAILABILITY_ASK_PREFERRED',
      entityType: 'availability', entityId: date,
      after: { scope, marked_waiting: changed, already_answered: leftAlone }
    });

    return ok({
      scope,
      asked: changed,
      marked_waiting: changed,
      already_answered_left_alone: leftAlone,
      delivery_date: date,
      requested_start: body.requested_start || '08:00',
      estimated_end: body.estimated_end || '15:00',
      /* Said in the response as well as the UI, so no caller can mistake this
         for a send. */
      message_sent: false,
      note: 'Recorded as waiting for a reply. No text was sent — copy the message and send it yourself.'
    });
  }

  const driverId = String(body.driver_id || '').trim();
  if (!driverId) return badRequest('driver_id is required');

  if (body.accept_alt) {
    const existing = await db.prepare(
      `SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`
    ).bind(date, driverId).first();
    if (!existing || !existing.alt_start) return badRequest('No alternate window has been proposed for that driver');
    /* Acceptance moves the real window; it is only ever recorded on a real yes. */
    await upsert(driverId, {
      requested_start: existing.alt_start, estimated_end: existing.alt_end,
      /* A window he was offered and said yes to is his stated window (ST1). */
      end_basis: 'STATED',
      response: 'YES', responded_at: ts, alt_status: 'ACCEPTED'
    });

    await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'AVAILABILITY_ALT_ACCEPTED',
      entityType: 'availability', entityId: driverId, after: { date, start: existing.alt_start, end: existing.alt_end } });
    return ok({ driver_id: driverId, response: 'YES', window: { start: existing.alt_start, end: existing.alt_end } });
  }

  if (body.alt_start || body.alt_end) {
    await upsert(driverId, {
      alt_start: body.alt_start || null, alt_end: body.alt_end || null,
      alt_status: 'PROPOSED', alt_proposed_at: ts
    });
    return ok({
      driver_id: driverId, alt_status: 'PROPOSED',
      draft_message: alternateWindowMessage({ startTime: pretty(body.alt_start), estimatedEnd: pretty(body.alt_end) }),
      note: 'Still PENDING until the driver actually accepts.'
    });
  }

  /* THE CONTRACT'S NAMES ARE ACCEPTED TOO (availability-state.mjs): CAN_DRIVE is YES, CANNOT_DRIVE is NO.
     NOT_ASKED puts the driver back to nothing on file for this day. */
  const ALIAS = { CAN_DRIVE: 'YES', CANNOT_DRIVE: 'NO' };
  const asGiven = String(body.response || body.state || '').toUpperCase();
  const response = ALIAS[asGiven] || asGiven;
  /* SOFT AVAILABILITY IS ITS OWN ANSWER (P3, 2026-09-20).
   *
   * "I could maybe drive, around 7, for one delivery" is not YES and it is not NO, and until now
   * it had to be recorded as one of them. Recorded as YES it becomes a driver the planner will
   * build a real route around — work promised to somebody who never agreed to it. Recorded as NO
   * it vanishes from the bench entirely, so HSF forgets the one person who could have covered a
   * late stop.
   *
   * MAYBE is stored with the window the driver actually gave and whatever limitation they stated,
   * and it is deliberately NOT a plannable answer: every reader of this column matches 'YES'
   * exactly, so a MAYBE driver can never be planned into a route or counted as confirmed. That is
   * the invariant — availability is not assignment — and it holds here for free rather than by
   * a rule somebody has to remember. */
  if (['YES', 'NO', 'PENDING', 'MAYBE', 'NOT_ASKED'].indexOf(response) === -1) {
    return badRequest('response must be YES, NO, MAYBE, PENDING or NOT_ASKED');
  }

  /* ONE TAP IS THE WHOLE DAY (availability-truth-1). whole_day clears whatever hours an older answer left;
     a NO carries no hours at all, so a driver who goes NO and then CAN DRIVE does not get last week's
     hours back. A YES or MAYBE that mentions no hours leaves the hours on file alone. */
  if (body.whole_day === true && response === 'YES') {
    body.requested_start = null; body.estimated_end = null; body.must_be_done_by = '';
  }
  if (response === 'NO' || response === 'NOT_ASKED') {
    body.requested_start = null; body.estimated_end = null;
    if (!body.must_be_done_by) body.must_be_done_by = '';
  }

  /* ---- "YES, BUT I HAVE TO BE DONE BY FOUR" (5.0H.75) ---------------------
   *
   * The owner asked whether Alton could work the whole route, which is a
   * question the roster could not answer: YES meant "I can work", full stop.
   *
   * TWO DIFFERENT END TIMES, AND CONFUSING THEM WOULD BE THE BUG.
   *   `estimated_end` on a round is the planner's expectation of when the day
   *   finishes — an estimate, and a normal overrun is fine.
   *   A hard end is the DRIVER'S CONSTRAINT: he has to be somewhere else.
   *
   * The column and the optimizer have honoured the second since 0038; nothing
   * ever wrote it. It is written here, and only when a caller actually says so,
   * so an ordinary YES stays an ordinary YES and nobody fills in a schedule. */
  let mustBeDoneBy;
  if (body.must_be_done_by !== undefined) {
    const t = String(body.must_be_done_by || '').trim();
    if (t && !/^\d{1,2}:\d{2}$/.test(t)) {
      return badRequest('A finish time looks like 16:00. Leave it out if there is no limit.',
        { field: 'must_be_done_by', entered: t });
    }
    /* A MAYBE CAN HAVE A DEADLINE TOO (LC1.1).
     *
     * This refused anything but a YES, and that was one writer disagreeing with another: the
     * driver's own path has always recorded a hard end on a MAYBE, and the staffing engine reads
     * exactly that when it solves a what-if for a candidate. "I could maybe help, but I have to
     * be done by two" is a real sentence, and refusing it here meant the same fact was storable
     * from a phone and not from the roster.
     *
     * A NO still refuses, because a finish time under a no is a contradiction. */
    if (t && response !== 'YES' && response !== 'MAYBE') {
      return badRequest('A finish time only means something with a YES or a MAYBE.');
    }
    mustBeDoneBy = t || null;
  }

  /* WHO GAVE THIS FINISH (ST1). A time Bray typed or ticked for this driver is STATED, and the planner
     keeps it exactly: a stated end gets no grace (effective-window.mjs; only an ACCEPTED offer's end
     gets ACCEPTED_OFFER_TOLERANCE_MIN). "He can work the whole day" records the
     plan's own finish so the question is answered — that is HSF's estimate, never his limit. The whole-
     day answer is the one caller that sends an end with no start field and no deadline. */
  const wholeDay = !!body.whole_day ||
    (body.requested_start === undefined && body.must_be_done_by === '' && !!body.estimated_end);
  const endBasis = (mustBeDoneBy || (body.estimated_end && !wholeDay)) ? 'STATED' : null;
  const prevRow = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
    .bind(date, driverId).first();
  /* A SECOND WINDOW (schedule-calendar-1, migration 0107): "7 to 12, then from 2:30". Only on a YES or a MAYBE, only
     after a stated first end, starting at or after it. A blank second start removes it; a NO, NOT ASKED or the
     whole-day tap removes it too. Checked before anything is written. */
  const hhmm = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  let second;   // undefined: not mentioned; null: remove it; { start, end }: write it
  if (response === 'NO' || response === 'NOT_ASKED' || response === 'PENDING' || body.whole_day === true) second = null;
  else if (body.second_start !== undefined || body.second_end !== undefined) {
    const s2 = String(body.second_start || '').trim(), e2 = String(body.second_end || '').trim();
    if (!s2 && !e2) second = null;
    else {
      if (!s2 || hhmm(s2) === null || (e2 && hhmm(e2) === null)) {
        return badRequest('A second window needs a start that looks like 14:30, and an end like 18:00 or nothing.', { field: 'second_start' });
      }
      const firstEnd = mustBeDoneBy !== undefined ? mustBeDoneBy
        : (prevRow && Number(prevRow.end_is_hard) && prevRow.estimated_end ? prevRow.estimated_end : null);
      if (!firstEnd) return badRequest('A second window comes after the first one ends: give the first window a "must leave by" time first.', { field: 'second_start' });
      if (hhmm(s2) < hhmm(firstEnd)) return badRequest('The second window has to start after the first one ends (' + firstEnd + ').', { field: 'second_start' });
      if (e2 && hhmm(e2) <= hhmm(s2)) return badRequest('The second window has to end after it starts.', { field: 'second_end' });
      second = { start: s2, end: e2 || null };
    }
  } else if (mustBeDoneBy === null) second = null;   // the first end was removed: nothing for a second window to follow
  await upsert(driverId, {
    response,
    responded_at: (response === 'PENDING' || response === 'NOT_ASKED') ? null : ts,
    end_basis: endBasis,
    requested_start: body.requested_start,
    /* A hard finish IS the end time for planning purposes. There is one field
       for when the day ends and one flag for whether it may slip. */
    estimated_end: mustBeDoneBy !== undefined
      ? (mustBeDoneBy || body.estimated_end) : body.estimated_end,
    end_is_hard: mustBeDoneBy !== undefined ? !!mustBeDoneBy : undefined,
    source: body.source || 'GROUP_CHAT',
    note: body.note
  });
  if (second !== undefined) {
    await (second
      ? db.prepare(`UPDATE driver_availability SET second_start = ?, second_end = ? WHERE delivery_date = ? AND driver_id = ?`)
        .bind(second.start, second.end, date, driverId)
      : db.prepare(`UPDATE driver_availability SET second_start = NULL, second_end = NULL
                     WHERE delivery_date = ? AND driver_id = ? AND (second_start IS NOT NULL OR second_end IS NOT NULL)`)
        .bind(date, driverId)).run();
  }
  /* WHO SAID IT, IN THE SAME BREATH AS THE ANSWER (availability-truth-1). The owner's tap is OWNER, the words
     of a message he relays are IMPORTED_MESSAGE, and changing what the DRIVER told HSF himself is recorded as
     an override, with the driver's answer kept and the owner's reason if he gave one. An identical re-tap
     changes nothing. */
  let saved = null;
  if (response === 'YES' || response === 'NO' || response === 'MAYBE') {
    const nowRow = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
      .bind(date, driverId).first();
    const st = stateOfRow(nowRow);
    const same = prevRow && stateOfRow(prevRow) === st && (prevRow.requested_start || null) === (nowRow.requested_start || null) &&
      (prevRow.estimated_end || null) === (nowRow.estimated_end || null) && !!Number(prevRow.end_is_hard) === !!Number(nowRow.end_is_hard);
    const src = SOURCES.includes(String(body.response_source || '')) ? body.response_source : (body.note ? 'IMPORTED_MESSAGE' : 'OWNER');
    if (!same) {
      const aud = await auditFor(db, { prev: prevRow, date, driverId, state: st, text: body.note || null, source: src,
        reason: body.reason || null });
      await db.prepare(`UPDATE driver_availability SET asked_at = ?, response_text = ?, response_source = ?, override = ?,
                          override_reason = ?, override_prior = ? WHERE id = ?`)
        .bind(aud.asked_at, aud.response_text, aud.response_source, aud.override, aud.override_reason, aud.override_prior, nowRow.id).run();
      if (aud.override) {
        await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'AVAILABILITY_OVERRIDE',
          entityType: 'driver', entityId: driverId, after: { date, from: stateOfRow(prevRow), to: st, reason: aud.override_reason } });
      }
    }
    /* The ask he answered is answered, wherever the answer was entered. */
    await db.prepare(`UPDATE driver_outreach SET state = 'ANSWERED', answer = ?, answered_at = ?
                       WHERE delivery_date = ? AND driver_id = ? AND state IN ('COPIED','SENT')`)
      .bind(response, ts, date, driverId).run().catch(() => null);
    const w = windowOfRow(nowRow);
    saved = { state: st, window: w, saved_as: savedAsWords({ state: st, window: w }) };
  }
  /* No revision bump here since 0016: the availability write above fires a
     database trigger that advances the global planning authority inside its own
     transaction — which is what turns "they withdrew" into REPLAN REQUIRED for
     any plan already on a screen. Endpoint code advancing the counter in a
     second call was the model that left eight writer classes uncovered. */

  /* WHERE HIS END IS MEASURED (day-recovery-1): "till 4 and he goes home" (LAST_DELIVERY, the default) or "back at the
     barn by 4" (BACK_AT_BARN). Only when the request says which; otherwise what is on file stands. */
  let endMeasure;
  if (body.end_measure !== undefined && body.end_measure !== null && body.end_measure !== '' && response === 'YES') {
    try {
      endMeasure = (await setEndMeasure(db, { date, driverId, measure: body.end_measure,
        actor: (actor && actor.identity) || 'operator' })).end_measure;
    } catch (e) { return badRequest(String((e && e.message) || e)); }
  }
  await audit(db, { actorType: 'OPERATOR', actorId: (actor && actor.identity) || 'operator', action: 'AVAILABILITY_' + response,
    entityType: 'availability', entityId: driverId, after: { date, response } });

  /* A SENT DAY WHOSE DRIVER JUST CHANGED (P2R). Withdrawing, or a hard end that
     tightened, is exactly what `repairSignals` looks for; the repair is worked
     out now, in the background, so Lyle opens the day to an answer rather than
     a question. It moves customers between drivers, so it waits for him. */
  await repairInBackground(context, date, response === 'YES' ? 'DRIVER_HOURS_CHANGED' : 'DRIVER_WITHDREW',
    driverId);
  /* STAFFING FOLLOWS THE DAY (CR1): recomputed in the background only if what it
     depends on changed. See staffing-refresh.mjs. */
  /* Staffing only: this request may start a route repair, and an event sync beside that solve
     takes the local runtime down (OCP1 gate). The feed catches up on the next TODAY load. */
  refreshStaffingInBackground(context, db, { coalesce: 3, include: [date], only: date });

  return ok({ driver_id: driverId, delivery_date: date, response, ...(saved || {}),
    ...(endMeasure ? { end_measure: endMeasure } : {}),
    must_be_done_by: mustBeDoneBy === undefined ? undefined : mustBeDoneBy,
    says: mustBeDoneBy
      ? 'Recorded. The planner will not build a day that finishes after ' +
        mustBeDoneBy + '.'
      : undefined });
});
