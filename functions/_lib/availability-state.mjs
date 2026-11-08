/* THE ONE MEANING OF "CAN THIS DRIVER DRIVE THAT DAY" (availability-truth-1, 2026-10-08).
 *
 * THE OWNER'S BUG. A driver said "yes" and the Saturday still looked short of drivers. Root cause:
 * availability-words.mjs read a bare "yes" as UNSURE (no time in it, so "not understood"), and the
 * planner only ever counts an answer it can plan with. Beside it, the word "no" matched inside "no
 * problem". The fault was not in one place, it was that "what a driver said" had several readers and
 * no single contract, so each screen and each query decided for itself what a stored string meant.
 *
 * THE CONTRACT. One state per (driver, delivery date):
 *
 *   NOT_ASKED     nobody has asked, nothing is on file
 *   ASKED         the owner tapped I SENT IT on the ask (or recorded the group round) and there is no answer
 *   CAN_DRIVE     yes, with a window: { whole_day, start, end, end_is_hard }. THE ONLY STATE THE PLANNER USES.
 *   CANNOT_DRIVE  no
 *   MAYBE         a hedge, or an answer nobody could read as yes or no, with the words kept as the note.
 *                 Shown to the owner. NEVER planned.
 *
 * COMMITTED, SELECTED and ASSIGNED are not answers. They are derived (an accepted work offer, the
 * owner's crew choice, an approved route) and are never typed by a person. TRAINED is a fact about the
 * driver and never implies availability.
 *
 * ONE TABLE, ONE MEANING. The table is driver_availability and its stored `response` vocabulary has
 * not changed (YES / NO / MAYBE / PENDING). What is new is that every reader asks THIS file what a row
 * means, and arbitrary strings never become planning truth: only the exact stored value YES plans.
 *
 * DATE-SPECIFIC. A row belongs to one delivery_date. Nothing here reads across dates, so an answer for
 * 10/3 is never an answer for 10/10.
 *
 * "ASKED" IS THE OWNER'S WORD, NOT A DELIVERY RECEIPT. HSF sends nothing and cannot see a text arrive.
 * Copying the words or opening Messages is not asking; the owner saying he sent it is. */
import { readAvailability, windowWords } from './availability-words.mjs';
import { effectiveWindow } from './effective-window.mjs';
import { newId, nowIso, audit, auditStatement } from './db.mjs';

export const STATES = Object.freeze(['NOT_ASKED', 'ASKED', 'CAN_DRIVE', 'CANNOT_DRIVE', 'MAYBE']);
export const ANSWER_STATES = Object.freeze(['CAN_DRIVE', 'CANNOT_DRIVE', 'MAYBE']);
/* Derived, never typed. Listed so nothing can write them. */
export const DERIVED_FLAGS = Object.freeze(['COMMITTED', 'SELECTED', 'ASSIGNED']);
export const SOURCES = Object.freeze(['OWNER', 'DRIVER_APP', 'IMPORTED_MESSAGE']);

/* The stored `response` for each state. The planner's SQL matches the literal 'YES', which is
   STORED.CAN_DRIVE; nothing else is planning truth. */
export const STORED = Object.freeze({ CAN_DRIVE: 'YES', CANNOT_DRIVE: 'NO', MAYBE: 'MAYBE', ASKED: 'PENDING', NOT_ASKED: 'NOT_ASKED' });

export const STATE_WORDS = Object.freeze({
  NOT_ASKED: 'NOT ASKED', ASKED: 'WAITING FOR ANSWER', CAN_DRIVE: 'CAN DRIVE', CANNOT_DRIVE: 'CAN’T DRIVE', MAYBE: 'MAYBE'
});

const mins = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t === null || t === undefined ? '' : t).trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/* ------------------------------------------------------------------ stored row → contract */

/* The stored levels (YES / NO / MAYBE / PENDING, with soft_level on a MAYBE) in ONE function.
   A MAYBE whose soft_level says AVAILABLE ("could work if you need me", the pre-contract soft answer)
   is still a MAYBE: it is shown, never planned, and the owner can tap CAN DRIVE. Anything that is not
   exactly one of the stored values reads as NOT_ASKED. */
export function stateOfRow(row, { asked = false } = {}) {
  const r = row ? String(row.response || '') : '';
  if (r === 'YES') return 'CAN_DRIVE';
  if (r === 'NO') return 'CANNOT_DRIVE';
  if (r === 'MAYBE') return 'MAYBE';
  if (r === 'PENDING') return 'ASKED';
  return asked ? 'ASKED' : 'NOT_ASKED';
}

/* THE PLANNER'S QUESTION. Exactly the stored YES, and nothing that merely looks like it. */
export const isCanDrive = (row) => !!row && String(row.response || '') === STORED.CAN_DRIVE;

/* A stored row's window in the contract's shape. CAN_DRIVE and MAYBE rows only. The end is a bound
   only when a person stated it (the hard tick, or end_basis STATED); an end HSF wrote itself (the
   group round's template, the whole-day answer's plan finish) is an estimate and reads as no end. */
export function windowOfRow(row) {
  if (!row) return null;
  const r = String(row.response || '');
  if (r !== 'YES' && r !== 'MAYBE') return null;
  const w = effectiveWindow(row);
  const hardEnd = w.end_is_hard && w.end ? w.end : null;
  const start = row.requested_start || null;
  /* A SECOND WINDOW (0107, schedule-calendar-1): "7 to 12, then from 2:30". Only after a stated first end, and only
     starting at or after it; the key is present only when there is one, so a one-window answer reads exactly as before.
     The planner reads the first window only (see the migration). */
  const s2 = mins(row.second_start), e2 = mins(row.second_end);
  const second = hardEnd && s2 !== null && s2 >= mins(hardEnd) && (e2 === null || e2 > s2)
    ? { start: row.second_start, end: e2 !== null ? row.second_end : null } : null;
  return { whole_day: r === 'YES' && !start && !hardEnd, start: start || null, end: hardEnd, end_is_hard: !!hardEnd,
    end_estimate: !hardEnd && row.estimated_end && r === 'YES' ? row.estimated_end : null, ...(second ? { second } : {}) };
}

const LEGACY_SOURCE = { DRIVER_APP: 'DRIVER_APP', GROUP_CHAT: 'IMPORTED_MESSAGE', DIRECT: 'OWNER', CALL: 'OWNER', OWNER: 'OWNER',
  IMPORTED_MESSAGE: 'IMPORTED_MESSAGE' };

/* A row, as the contract describes it. `asked` is the owner's I SENT IT (see the header). */
export function canonicalOf(row, { asked = false, askedAt = null } = {}) {
  const state = stateOfRow(row, { asked });
  const window = windowOfRow(row);
  return {
    state, state_words: STATE_WORDS[state],
    plannable: state === 'CAN_DRIVE',
    window,
    note: row && row.note ? row.note : null,
    response_text: row ? (row.response_text || row.note || null) : null,
    response_source: row ? (row.response_source || LEGACY_SOURCE[String(row.source || '')] || null) : null,
    asked_at: (row && row.asked_at) || askedAt || null,
    responded_at: row ? row.responded_at || null : null,
    override: !!(row && Number(row.override)),
    override_reason: row ? row.override_reason || null : null,
    /* Derived, never typed: an accepted work offer. Selected and assigned come from the owner's crew
       choice and the approved route, which only the callers that read those can say. */
    committed: !!(row && String(row.response) === 'YES' && row.commit_offer_id)
  };
}

/* ------------------------------------------------------------------ free text → contract */

/* What the owner is shown BEFORE saving ("Saved as: CAN DRIVE, all day"). */
export function savedAsWords({ state, window, understood = true, needs_am_pm = false, hedged = false } = {}) {
  if (state === 'CAN_DRIVE') {
    return STATE_WORDS.CAN_DRIVE + ', ' + ((window && window.whole_day) || !window ? 'all day' : windowWords(window).replace(/ \(hard stop\)$/, ' (must leave by then)').replace(/ \(has to be done by then\)$/, ' (must leave by then)'));
  }
  if (state === 'CANNOT_DRIVE') return STATE_WORDS.CANNOT_DRIVE;
  if (state === 'MAYBE') {
    if (needs_am_pm) return 'MAYBE, morning or evening is not clear';
    if (hedged) return 'MAYBE, saved with their words';
    return understood ? 'MAYBE' : 'MAYBE, not read as a yes or a no';
  }
  return STATE_WORDS[state] || '';
}

/* THE FREE-TEXT RULE, in the contract's terms. No interpreter: availability-words.mjs holds the
   handful of patterns, this only reshapes the answer. */
export function readFreeText(text) {
  const r = readAvailability(text);
  const state = r.state || null;
  const window = { whole_day: r.whole_day && state === 'CAN_DRIVE', start: r.start, end: r.end, end_is_hard: !!r.end && r.end_is_hard };
  return {
    state, window, note: r.note, understood: r.understood, needs_am_pm: r.needs_am_pm, hedged: r.hedged,
    saved_as: state ? savedAsWords({ state, window, understood: r.understood, needs_am_pm: r.needs_am_pm, hedged: r.hedged }) : null,
    save_state: state
  };
}

/* ------------------------------------------------------------------ contract → stored row */

/* The same hours, and the same kind of end: a soft estimate and a hard limit are different answers. */
const sameWindow = (a, b) => {
  const x = a || {}, y = b || {};
  return (x.start || null) === (y.start || null) && (x.end || null) === (y.end || null) &&
    (!(x.end || y.end) || !!Number(x.hard || 0) === !!Number(y.hard || 0));
};

/* The stored columns for one answer. A NO carries no hours. A CAN_DRIVE with no window is the whole
   day and clears whatever hours an older answer left behind. Hours are never invented. */
export function storedFor(state, window) {
  const w = window || {};
  if (state === 'CANNOT_DRIVE') {
    return { response: 'NO', soft_level: null, requested_start: null, estimated_end: null, end_is_hard: 0, end_basis: null };
  }
  const start = w.whole_day ? null : (w.start || null);
  const end = w.whole_day ? null : (w.end || null);
  if (state === 'CAN_DRIVE') {
    return { response: 'YES', soft_level: null, requested_start: start, estimated_end: end,
      end_is_hard: end ? (w.end_is_hard === false ? 0 : 1) : 0, end_basis: end ? 'STATED' : null };
  }
  if (state === 'MAYBE') {
    return { response: 'MAYBE', soft_level: 'UNSURE', requested_start: start, estimated_end: end,
      end_is_hard: end ? (w.end_is_hard ? 1 : 0) : 0, end_basis: end ? 'STATED' : null };
  }
  throw new Error('storedFor: ' + state + ' is not an answer');
}

export class AvailabilityError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; this.extra = extra || {}; }
}

/* THE AUDIT COLUMNS OF ONE ANSWER, shared by every path that writes a row (this file's recordAnswer and
   the owner's availability endpoint, which merges hours its own way). Who said it, the words as given,
   when the owner asked (his I SENT IT, never a delivery receipt), and, when the owner (or a message he
   relays) changes what the DRIVER told HSF himself, that it is an override and what the driver had
   said. A driver speaking again clears it: it is his answer again. */
export async function auditFor(db, { prev = null, before = null, date, driverId, state, text = null, source, reason = null }) {
  const was = before || canonicalOf(prev);
  const asked = await db.prepare(
    `SELECT MAX(sent_at) AS t FROM driver_outreach WHERE delivery_date = ? AND driver_id = ? AND sent_at IS NOT NULL`)
    .bind(date, driverId).first().catch(() => null);
  const asked_at = (asked && asked.t) || (prev && prev.asked_at) || null;
  let override = 0, override_prior = null, override_reason = null;
  if (source !== 'DRIVER_APP') {
    const driverSpoke = prev && was.response_source === 'DRIVER_APP' && prev.responded_at && was.state !== 'ASKED' && was.state !== 'NOT_ASKED';
    if (driverSpoke) {
      override = 1;
      override_prior = JSON.stringify({ state: was.state, window: was.window, text: was.response_text, at: prev.responded_at });
      override_reason = reason ? String(reason).trim().slice(0, 300) : null;
    } else if (prev && Number(prev.override)) {
      override = 1; override_prior = prev.override_prior || null;
      override_reason = reason ? String(reason).trim().slice(0, 300) : (prev.override_reason || null);
    }
  }
  return { asked_at, response_text: text ? String(text).trim().slice(0, 400) || null : null, response_source: source,
    override, override_reason, override_prior };
}

/* Is this write the answer that is already on file? Then nothing about it should change. */
export function isSameAnswer(prev, state, window) {
  if (!prev) return false;
  const before = canonicalOf(prev);
  const f = state === 'CANNOT_DRIVE' || ANSWER_STATES.includes(state) ? storedFor(state, window) : null;
  return !!f && before.state === state && sameWindow({ start: prev.requested_start, end: prev.estimated_end, hard: prev.end_is_hard },
    { start: f.requested_start, end: f.estimated_end, hard: f.end_is_hard });
}

/* THE ONE WRITER OF AN ANSWER.
 *
 * Every typed answer (the owner's tap, the owner's relayed words, the driver's own phone) lands here
 * and in one row. It never invents hours, never infers a send, and never lets a person write
 * COMMITTED, SELECTED or ASSIGNED. The audit columns are filled in the same statement as the answer:
 * who said it (OWNER / DRIVER_APP / IMPORTED_MESSAGE), the words as given, when, when the owner asked,
 * and, when the owner changes an answer the driver gave himself, that it is an override and what the
 * driver had said.
 *
 * Returns what changed. It raises no card and starts no solve: the callers do (they know the request).
 * An identical re-tap changes nothing at all, so a second tap neither bumps the planning authority nor
 * turns a driver's own answer into the owner's. */
export async function recordAnswer(db, { date, driverId, state, window = null, text = null, source = 'OWNER',
                                         legacySource = null, actor = 'operator', actorType = 'OPERATOR',
                                         reason = null, now = null, acceptOffer = null }) {
  if (!ANSWER_STATES.includes(state)) throw new AvailabilityError('BAD_STATE', 'state must be CAN_DRIVE, CANNOT_DRIVE or MAYBE');
  if (!SOURCES.includes(source)) throw new AvailabilityError('BAD_SOURCE', 'source must be OWNER, DRIVER_APP or IMPORTED_MESSAGE');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new AvailabilityError('BAD_DATE', 'date=YYYY-MM-DD is required');
  if (!driverId) throw new AvailabilityError('DRIVER_REQUIRED', 'driver_id is required');
  for (const k of ['start', 'end']) {
    if (window && window[k] && mins(window[k]) === null) throw new AvailabilityError('BAD_TIME', 'A time looks like 09:00.');
  }
  const ts = now || nowIso();
  const cleanText = text ? String(text).trim().slice(0, 400) || null : null;

  const prev = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
    .bind(date, driverId).first();
  const before = canonicalOf(prev);
  /* ACCEPTING A WORK OFFER is a yes that does not rewrite what he said he could do (ST1): his own hours
     stay as he gave them, and only a row holding none takes the offer's terms. */
  let f;
  if (acceptOffer) {
    const own = !!acceptOffer.keepOwnHours && prev;
    const t = acceptOffer.terms || {};
    f = { response: 'YES', soft_level: null,
      requested_start: own ? prev.requested_start : (t.start || null), estimated_end: own ? prev.estimated_end : (t.end || null),
      end_is_hard: own ? (prev.end_is_hard ? 1 : 0) : 0, end_basis: own ? (prev.end_basis || null) : null };
  } else f = storedFor(state, window);
  const next = { start: f.requested_start, end: f.estimated_end, hard: f.end_is_hard };
  const was = prev ? { start: prev.requested_start, end: prev.estimated_end, hard: prev.end_is_hard } : null;

  /* An identical answer from the same kind of source changes nothing. */
  if (!acceptOffer && prev && before.state === state && sameWindow(was, next) &&
      (before.response_source === source || source === 'OWNER') && (cleanText === null || cleanText === (prev.note || null))) {
    return { changed: false, state, before, window: before.window, prev, stored: prev,
      saved_as: savedAsWords({ state, window: before.window }) };
  }

  const aud = await auditFor(db, { prev, before, date, driverId, state, text: cleanText, source, reason });
  const { override, override_prior: overridePrior, override_reason: overrideReason, asked_at: askedAt } = aud;

  /* An accepted work offer survives only an answer that still says yes, to the same hours. */
  const keepCommit = !!(prev && prev.commit_offer_id && String(prev.response) === 'YES' && state === 'CAN_DRIVE' &&
    sameWindow(was, next));
  const row = {
    ...f, responded_at: ts, source: legacySource || (source === 'DRIVER_APP' ? 'DRIVER_APP' : 'DIRECT'),
    note: cleanText !== null || !acceptOffer || !prev ? cleanText : prev.note,
    commit_offer_id: acceptOffer ? acceptOffer.offerId : (keepCommit ? prev.commit_offer_id : null),
    asked_at: askedAt, response_text: cleanText, response_source: source,
    override, override_reason: overrideReason, override_prior: overridePrior
  };

  if (!prev) {
    await db.prepare(
      `INSERT INTO driver_availability (id, driver_id, delivery_date, requested_start, estimated_end, end_is_hard, end_basis, response,
         responded_at, source, note, soft_level, commit_offer_id, asked_at, response_text, response_source, override, override_reason,
         override_prior, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId('avl'), driverId, date, row.requested_start, row.estimated_end, row.end_is_hard, row.end_basis, row.response,
        row.responded_at, row.source, row.note, row.soft_level, row.commit_offer_id, row.asked_at, row.response_text,
        row.response_source, row.override, row.override_reason, row.override_prior, ts, ts).run();
  } else {
    await db.prepare(
      `UPDATE driver_availability SET requested_start = ?, estimated_end = ?, end_is_hard = ?, end_basis = ?, response = ?,
              responded_at = ?, source = ?, note = ?, soft_level = ?, commit_offer_id = ?, asked_at = ?, response_text = ?,
              response_source = ?, override = ?, override_reason = ?, override_prior = ?, updated_at = ?
        WHERE id = ?`)
      .bind(row.requested_start, row.estimated_end, row.end_is_hard, row.end_basis, row.response,
        row.responded_at, row.source, row.note, row.soft_level, row.commit_offer_id, row.asked_at, row.response_text,
        row.response_source, row.override, row.override_reason, row.override_prior, ts, prev.id).run();
  }

  /* A SECOND WINDOW (0107) only follows a stated first end: a NO, or an answer with no hard end, removes it. */
  if (state === 'CANNOT_DRIVE' || !(row.estimated_end && Number(row.end_is_hard))) {
    await db.prepare(`UPDATE driver_availability SET second_start = NULL, second_end = NULL
                       WHERE delivery_date = ? AND driver_id = ? AND (second_start IS NOT NULL OR second_end IS NOT NULL)`)
      .bind(date, driverId).run().catch(() => null);
  }

  /* The ask this answers is answered. (Asks that were never recorded stay as they were.) */
  await db.prepare(`UPDATE driver_outreach SET state = 'ANSWERED', answer = ?, answer_said = ?, answered_at = ?
                     WHERE delivery_date = ? AND driver_id = ? AND state IN ('COPIED','SENT')`)
    .bind(state === 'CAN_DRIVE' ? 'YES' : (state === 'CANNOT_DRIVE' ? 'NO' : 'MAYBE'), cleanText, ts, date, driverId).run().catch(() => null);

  if (override) {
    await audit(db, { actorType, actorId: actor, action: 'AVAILABILITY_OVERRIDE', entityType: 'driver', entityId: driverId,
      after: { date, from: before.state, to: state, reason: overrideReason } }).catch(() => null);
  }

  const after = canonicalOf({ ...(prev || {}), ...row, id: prev ? prev.id : undefined });
  /* A driver who could drive and no longer can (or whose finish moved earlier) is a commitment that changed. */
  const wasCan = before.state === 'CAN_DRIVE';
  const earlier = !!(row.estimated_end && prev && prev.estimated_end && mins(row.estimated_end) < mins(prev.estimated_end));
  return { changed: true, state, before, after, window: after.window, override: !!override, prev, stored: row,
    saved_as: savedAsWords({ state, window: after.window }),
    commitment_changed: wasCan && (state !== 'CAN_DRIVE' || earlier) };
}

/* ------------------------------------------------------------------ the owner's words to a driver */

const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

/* "Saturday 10/10": the weekday and the date a driver reads in a text. */
/* WHERE HIS END IS MEASURED (day-recovery-1, 0124): LAST_DELIVERY (the default: his last delivery done by the end he said,
   then he goes home) or BACK_AT_BARN. The one writer of driver_availability.end_measure; audited. A row with no answer
   on file is refused (there is no end to measure). Returns { ok, end_measure, changed }. */
export async function setEndMeasure(db, { date, driverId, measure, actor = 'operator' }) {
  const m = String(measure || '').toUpperCase();
  if (m !== 'LAST_DELIVERY' && m !== 'BACK_AT_BARN') throw new AvailabilityError('BAD_END_MEASURE', 'end_measure is LAST_DELIVERY or BACK_AT_BARN');
  const row = await db.prepare(`SELECT id, end_measure FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
    .bind(date, driverId).first().catch(() => null);
  if (!row) throw new AvailabilityError('NO_ANSWER', 'He has no answer on file for this day.');
  const was = String(row.end_measure || '').toUpperCase() === 'BACK_AT_BARN' ? 'BACK_AT_BARN' : 'LAST_DELIVERY';
  if (was === m) return { ok: true, end_measure: m, changed: false };
  const ts = nowIso();
  await db.batch([
    db.prepare(`UPDATE driver_availability SET end_measure = ?, updated_at = ? WHERE id = ?`).bind(m === 'LAST_DELIVERY' ? null : m, ts, row.id),
    auditStatement(db, { actorType: 'OPERATOR', actorId: actor, action: 'AVAILABILITY_END_MEASURE', entityType: 'driver', entityId: driverId,
      before: { date, end_measure: was }, after: { date, end_measure: m } })
  ]);
  return { ok: true, end_measure: m, changed: true };
}

export function askDayWords(date) {
  const d = new Date(date + 'T12:00:00Z');
  if (isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }) + ' ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate();
}

/* THE GROUP ASK (owner rule 2026-10-11). Drivers are asked by ONE group text, never one text per person:
   first the team, then, only if the day is still short, everyone else. A restriction ("done by 12") is asked
   for in the same text and clarified afterwards with whoever says yes. One sentence, three ways to answer. */
export function groupAskText({ date, scope = 'TEAM' }) {
  return 'Hi ' + (scope === 'EVERYONE' ? 'everyone' : 'team') + ', can you drive ' + askDayWords(date) +
    '? Reply YES (all day), YES with your hours, or NO. Tell me if you have to be done by a certain time.';
}
