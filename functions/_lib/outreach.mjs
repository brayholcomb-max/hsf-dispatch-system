/* ASKING THE RIGHT DRIVER FOR THE RIGHT HOURS (DO1, 2026-09-22).
 *
 * The staffing engine (staffing-decision.mjs, P3) already knows how many drivers a day needs, who
 * would be best, and what each person's day would be — barn time, finish, paid time, pay, truck.
 * This file is DOWNSTREAM of that answer and never solves anything itself: it turns the stored
 * answer (staffing-refresh.mjs) into the few asks Bray should send, the words to send, and a fast
 * way to record what came back.
 *
 * TWO KINDS OF ASK, AND THE DIFFERENCE IS A PROMISE.
 *
 *   SOFT ASK    "could you, if we need you?" — no work promised. Used when the day is GETTING
 *               TIGHT: today's orders fit, but plausible demand might need someone. A yes is SOFT
 *               AVAILABLE: the staffing engine may plan around it for what-ifs and ranking, and it
 *               is NEVER planned onto a route (the planner reads response = 'YES' only).
 *   WORK OFFER  real work from the current plan: be at the barn around X, done around Y. Used when
 *               the day is REQUIRED, or after Bray chooses a cheaper (SUGGESTED) or better-prepared
 *               (resilience) plan. A yes is WORK CONFIRMED — a YES tied to the exact offer he
 *               accepted (commit_offer_id). HSF then owes him that work.
 *
 * COMMITMENT INTEGRITY. A confirmed driver is never quietly removed. When a later plan would drop
 * him, or move his finish or paid time materially, Bray is told (DRIVER_SHIFT_CHANGED) and decides;
 * nothing changes his answer but a person. When a confirmed driver changes his own plans, that is
 * raised at once (DRIVER_COMMITMENT_CHANGED) and staffing recomputes.
 *
 * HSF SENDS NOTHING. A draft is derived; COPIED means the words reached Bray's clipboard and
 * Messages opened; SENT only when Bray says he sent it; the answer only when Bray records it.
 */
import { newId, nowIso, audit } from './db.mjs';
import { storedStaffing } from './staffing-refresh.mjs';
import { readAvailability, windowWords } from './availability-words.mjs';
import { canonicalOf, recordAnswer, readFreeText, askText, groupAskText, AvailabilityError } from './availability-state.mjs';
import { dayFeasibility } from './day-feasibility.mjs';
import { raiseMany, dischargeMany } from './obligations.mjs';
import { defaultAssumptions } from './optimizer/adapter.mjs';
import { businessToday, businessDate } from './business-date.mjs';

/* Operating choices, not optimized truths. One place to change them. */
export const OUTREACH_POLICY = Object.freeze({
  /* A confirmed driver's shift has "materially" changed when it finishes this much later than he
     accepted, pays this much more, or pays this much less; or when the plan drops him or adds a
     reload. A few minutes of optimizer drift is not news. */
  LATER_FINISH_MIN: 30,
  MORE_PAID_MIN: 30,
  LESS_PAID_MIN: 60,
  /* A soft answer is reused for planning; Bray is asked to RECONFIRM it only once it is this old
     AND the day is this close. No universal expiry is invented. */
  RECONFIRM_AFTER_DAYS: 5,
  RECONFIRM_WITHIN_DAYS: 2,
  /* How many soft asks a GETTING TIGHT day suggests at once — a bench, not a blast. */
  SOFT_ASKS_WHEN_TIGHT: 2
});
const BARN_RETURN_MIN = defaultAssumptions().dayLatestReturnMin;   // the 7 PM rule, from the planner itself

/* Which of the five rows on the contact screen a status sits in. */
const GROUP_OF = { NOT_ASKED: 'NEEDS_ASKING', ASKED: 'WAITING', WORK_OFFERED: 'WAITING', CAN_DRIVE: 'CAN_DRIVE',
  WORK_CONFIRMED: 'CAN_DRIVE', ASSIGNED: 'CAN_DRIVE', UNAVAILABLE: 'CANNOT', SOFT_AVAILABLE: 'MAYBE', UNSURE: 'MAYBE' };

export const STATUS_WORDS = {
  NOT_ASKED: 'Not asked', ASKED: 'Asked, no answer yet', CAN_DRIVE: 'Can drive', SOFT_AVAILABLE: 'Could work, not booked',
  UNSURE: 'Maybe', UNAVAILABLE: 'Can’t this day', WORK_OFFERED: 'Work offered, waiting',
  WORK_CONFIRMED: 'Work confirmed', ASSIGNED: 'On the route'
};

const mins = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = (n) => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
/* The planner's clock words ("8:00 AM") back to minutes. */
function clockMins(words) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(words || '').trim());
  if (!m) return mins(words);
  let h = Number(m[1]) % 12; if (/pm/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}
const clockWords = (n) => { if (n === null || n === undefined) return null; const h = Math.floor(n / 60), m = n % 60;
  return ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };
const roundUp5 = (n) => Math.ceil(n / 5) * 5;
export const durationWords = (m) => (m === null || m === undefined) ? null
  : (Math.floor(m / 60) ? Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '') : (m % 60) + 'm');
const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);

/* "this Saturday" when it is this week; otherwise the date the way a person says it. */
export function dayPhrase(date, today = businessToday()) {
  const d = new Date(date + 'T12:00:00Z');
  const weekday = d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const ahead = daysBetween(today, date);
  if (ahead === 0) return 'today';
  if (ahead === 1) return 'tomorrow';
  if (ahead > 1 && ahead < 7) return 'this ' + weekday;
  return 'on ' + weekday + ', ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/* ------------------------------------------------------------------ the words Bray sends */

/* THE ASK (availability-truth-1). One sentence, three ways to answer it ("Hi Lowell, can you drive
   Saturday 10/10? Reply YES (all day), YES with your hours, or NO."). It promises no work: a yes says the
   driver CAN drive, and what he drives comes from the plan. The old SOFT ASK wording ("I can't promise
   work yet") is retired with the soft/hard split of a YES. */
export function softAskText({ name, date }) {
  return askText({ name, date });
}

/* A WORK OFFER quotes the plan's own shift: the barn time, and an expected finish rounded up to five
   minutes and said as "around", because it is an estimate. */
export function workOfferText({ name, date, today, start, end }) {
  return 'Hey ' + first(name) + ', we have work for you ' + dayPhrase(date, today) + '. ' +
    'We’d need you at the barn around ' + clockWords(start) + ' and expect you to be done around ' +
    clockWords(roundUp5(end)) + '. Can you confirm that works?';
}

/* When HSF has to take back work somebody accepted — only after Bray decides to. */
export function releaseText({ name, date, today }) {
  return 'Hey ' + first(name) + ', it turns out we won’t need you ' + dayPhrase(date, today) +
    ' after all. Sorry for the change, and thanks for being ready to help.';
}

/* ------------------------------------------------------------------ statuses */

export function statusOf(av, { liveOffer = null, liveSoft = null, assigned = false } = {}) {
  if (assigned) return 'ASSIGNED';
  const r = String((av && av.response) || '');
  /* A YES is CAN DRIVE. It is WORK CONFIRMED only when it is tied to a work offer he accepted: a
     commitment is derived from that, never typed (availability-state.mjs). */
  if (r === 'YES') return av.commit_offer_id ? 'WORK_CONFIRMED' : 'CAN_DRIVE';
  if (r === 'NO') return 'UNAVAILABLE';
  if (liveOffer) return 'WORK_OFFERED';
  if (r === 'MAYBE') return String(av.soft_level || '').toUpperCase() === 'AVAILABLE' ? 'SOFT_AVAILABLE' : 'UNSURE';
  /* ASKED comes from the ask itself, and only from the owner's I SENT IT: callers pass liveSoft and
     liveOffer only for an ask in state SENT. Copying the words or opening Messages is not asking.
     (A PENDING row from the group-message workflow is asked too: the owner recorded that round.) */
  if (r === 'PENDING' || liveSoft) return 'ASKED';
  return 'NOT_ASKED';
}

/* The truck, in the words Bray needs: OBSERVED on a real load, STATED by a person, or ESTIMATED
   from a model or the fleet. HSF never calls a truck "measured"; nothing measures one. */
function truckWords(basis, truck) {
  const ev = String((truck && truck.capacity_evidence) || '').toUpperCase();
  /* The truck's own evidence decides, whenever the answer did not plan him on a stand-in. */
  if ((basis === 'RECORDED' || !basis) && ev === 'OBSERVED') return 'OBSERVED';
  if ((basis === 'RECORDED' || !basis) && ev === 'ESTIMATED') return 'STATED';
  if (!basis && !truck) return null;
  return 'ESTIMATED';
}

/* THE COMMITMENTS HSF HAS MADE, AGAINST THE CURRENT PLAN. Pure. */
export function commitmentFindings({ decision, avail = [], offers = [], policy = OUTREACH_POLICY }) {
  const byId = new Map(offers.map((o) => [o.id, o]));
  const out = [];
  for (const a of avail) {
    if (String(a.response || '').toUpperCase() !== 'YES' || !a.commit_offer_id) continue;
    const offer = byId.get(a.commit_offer_id);
    if (!offer) continue;
    const work = ((decision || {}).crew_work || {})[a.driver_id] || null;
    const accepted = { start: mins(offer.window_start), end: mins(offer.window_end), paid: offer.paid_minutes,
      reloads: offer.reloads || 0 };
    if (!work) { out.push({ driver_id: a.driver_id, kind: 'WORK_REMOVED', accepted, now: null }); continue; }
    const now = { start: clockMins(work.starts_at), end: clockMins(work.ends_at), paid: work.paid_minutes,
      reloads: work.reloads || 0 };
    const kinds = [];
    if (now.end !== null && accepted.end !== null && now.end - accepted.end >= policy.LATER_FINISH_MIN) kinds.push('FINISH_LATER');
    if (Number.isFinite(now.paid) && Number.isFinite(accepted.paid)) {
      if (now.paid - accepted.paid >= policy.MORE_PAID_MIN && !kinds.includes('FINISH_LATER')) kinds.push('MORE_PAID');
      if (accepted.paid - now.paid >= policy.LESS_PAID_MIN) kinds.push('LESS_PAID');
    }
    if (now.reloads > accepted.reloads) kinds.push('RELOAD_ADDED');
    if (kinds.length) out.push({ driver_id: a.driver_id, kind: kinds[0], kinds, accepted, now });
  }
  return out;
}
function findingWords(f, name) {
  const who = first(name);
  const was = (f.accepted.start !== null ? clockWords(f.accepted.start) + '–' + clockWords(f.accepted.end) : 'the shift he accepted');
  switch (f.kind) {
    case 'WORK_REMOVED': return who + ' accepted ' + was + ', and the current plan no longer uses him. ' +
      'HSF has not taken the work back. Keep him (open the day) or release him with a text.';
    case 'FINISH_LATER': return who + ' accepted ' + was + '; the plan now has him done around ' + clockWords(f.now.end) +
      '. Check that still works for him.';
    case 'MORE_PAID': return who + '’s day grew to about ' + durationWords(f.now.paid) + ' (he accepted ' +
      durationWords(f.accepted.paid) + '). Check that still works for him.';
    case 'LESS_PAID': return who + '’s day shrank to about ' + durationWords(f.now.paid) + ' (he accepted ' +
      durationWords(f.accepted.paid) + '). Tell him before Saturday.';
    case 'RELOAD_ADDED': return who + '’s day now has a reload he did not accept. Check that still works for him.';
    default: return who + '’s shift changed.';
  }
}

/* ------------------------------------------------------------------ the view */

async function loadDay(db, date) {
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []).catch(() => []);
  const [staffing, avail, offers, drivers, routes, choiceRow, trucks] = await Promise.all([
    storedStaffing(db, date),
    q(`SELECT * FROM driver_availability WHERE delivery_date = ?`, date),
    q(`SELECT * FROM driver_outreach WHERE delivery_date = ? ORDER BY created_at`, date),
    q(`SELECT id, display_name, phone, preferred_group, role, training_status, active FROM drivers
        WHERE practice_session_id IS NULL`),
    q(`SELECT r.driver_id, COUNT(s.id) AS stops FROM routes r JOIN route_stops s ON s.route_id = r.id
        WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status <> 'CANCELED' GROUP BY r.driver_id`, date),
    db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind('staffing_choice:' + date).first().catch(() => null),
    q(`SELECT driver_id, capacity_evidence FROM trucks WHERE active = 1 AND practice_session_id IS NULL`)
  ]);
  let choice = null; try { choice = choiceRow ? JSON.parse(choiceRow.value_json) : null; } catch { choice = null; }
  return { staffing, avail, offers, drivers, routes, choice, trucks };
}

/* THE GROUP ROUND (owner rule 2026-10-11). Drivers are asked by ONE group text: step 1 the TEAM (the preferred
   drivers), then step 2 EVERYONE ELSE, offered only when the team has been asked and the day is still short.
   Nobody is texted one by one. Recipients leave out inactive drivers and anyone who already answered NO for
   this date; an answer of YES or NOT SURE stays on the list (it is one group text, and they are in the group).
   Answers are still recorded per driver. Pure. */
export const GROUP_REASON = Object.freeze({ TEAM: 'GROUP_TEAM', EVERYONE: 'GROUP_EVERYONE' });
export function groupRound({ date, drivers, avail, offers, staffing = null, feasibility = null }) {
  const availBy = new Map(avail.map((a) => [a.driver_id, a]));
  const eligible = drivers.filter((x) => {
    if (x.active !== undefined && x.active !== null && !Number(x.active)) return false;
    const role = String(x.role || '').toUpperCase();
    if (!(role === '' || role === 'DRIVER' || role === 'BOTH')) return false;
    const a = availBy.get(x.id);
    return !(a && String(a.response || '').toUpperCase() === 'NO');
  });
  const rec = (x) => ({ driver_id: x.id, name: x.display_name, first: first(x.display_name), phone: x.phone || null });
  const byName = (a, b) => String(a.name).localeCompare(String(b.name));
  const team = eligible.filter((x) => Number(x.preferred_group)).map(rec).sort(byName);
  const rest = eligible.filter((x) => !Number(x.preferred_group)).map(rec).sort(byName);
  const sentAt = (scope) => {
    const rows = offers.filter((o) => o.reason === GROUP_REASON[scope] && (o.state === 'SENT' || o.state === 'ANSWERED') && o.sent_at)
      .map((o) => o.sent_at).sort();
    return rows.length ? rows[rows.length - 1] : null;
  };
  const d = (staffing && staffing.decision) || null;
  const short = feasibility ? feasibility.state === 'NOT_ENOUGH_CAPACITY' : !!(d && d.state === 'REQUIRED');
  const teamSent = sentAt('TEAM'), everyoneSent = sentAt('EVERYONE');
  return {
    team: { recipients: team, message: groupAskText({ date, scope: 'TEAM' }), sent: !!teamSent, sent_at: teamSent },
    everyone: {
      /* Only when the day is still short AND the team has been asked (or there is no team to ask). */
      offered: rest.length > 0 && short && (!!teamSent || team.length === 0),
      recipients: rest, message: groupAskText({ date, scope: 'EVERYONE' }), sent: !!everyoneSent, sent_at: everyoneSent
    },
    short
  };
}

/* EVERYTHING BRAY NEEDS TO STAFF ONE DAY, AND THE ONE LINE LYLE NEEDS. No solve. */
export async function outreachView(db, date, { today = businessToday(), now = Date.now(), env = null } = {}) {
  const [day, feasibility] = await Promise.all([loadDay(db, date), dayFeasibility(db, date).catch(() => null)]);
  return buildView({ date, today, now, ...day, feasibility });
}

export function buildView({ date, today, now = Date.now(), staffing, avail, offers, drivers, routes, choice,
                            trucks = [], policy = OUTREACH_POLICY, feasibility = null }) {
  const truckBy = new Map(trucks.map((t) => [t.driver_id, t]));
  const d = (staffing && staffing.decision) || null;
  const byDriver = new Map(drivers.map((x) => [x.id, x]));
  const availBy = new Map(avail.map((a) => [a.driver_id, a]));
  const assigned = new Set(routes.filter((r) => Number(r.stops) > 0).map((r) => r.driver_id));
  const live = new Map();
  for (const o of offers) if (o.state === 'COPIED' || o.state === 'SENT') live.set(o.driver_id + '|' + o.kind, o);
  const liveOffer = (id) => live.get(id + '|WORK_OFFER') || null;
  /* ASKED means the owner tapped I SENT IT. An ask whose words were only copied is not one. */
  const sentOnly = (o) => (o && o.state === 'SENT' ? o : null);
  const findings = d ? commitmentFindings({ decision: d, avail, offers, policy }) : [];
  const findingBy = new Map(findings.map((f) => [f.driver_id, f]));

  /* Who is relevant to this day: the confirmed crew, anyone who has answered or been asked, and
     the people the engine would ask. */
  const ids = new Set();
  for (const a of avail) ids.add(a.driver_id);
  for (const o of offers) ids.add(o.driver_id);
  if (d) {
    for (const a of d.ask || []) ids.add(a.driver_id);
    for (const b of d.bench || []) ids.add(b.driver_id);
    for (const id of Object.keys(d.crew_work || {})) ids.add(id);
  }
  /* EVERY DRIVER WHO DRIVES IS ON THE DAY'S SHEET (availability-truth-1): the ones nobody has asked
     are the NEEDS ASKING group, so the owner never has to go looking for who is left. */
  for (const dr of drivers) {
    const role = String(dr.role || '').toUpperCase();
    if (dr.active !== undefined && dr.active !== null && !Number(dr.active)) continue;
    if (role === '' || role === 'DRIVER' || role === 'BOTH') ids.add(dr.id);
  }
  const askBy = new Map(((d && d.ask) || []).map((a) => [a.driver_id, a]));
  const benchBy = new Map(((d && d.bench) || []).map((b) => [b.driver_id, b]));

  /* WHO GETS WHICH KIND OF ASK. The engine decides who is needed; this only decides how to ask. */
  const offerFor = new Map();        // driver → { work, reason }
  const state = d ? d.state : null;
  const chosen = choice && choice.option;
  if (d && state === 'REQUIRED' && d.required_more) {
    for (const id of (d.fewest_added || []).slice(0, d.required_more)) {
      offerFor.set(id, { work: (d.fewest_work || {})[id] || (askBy.get(id) || {}).work || null, reason: 'REQUIRED' });
    }
  }
  if (d && state === 'SUGGESTED' && chosen === 'SUGGESTED') {
    for (const id of d.best_added || []) offerFor.set(id, { work: (d.best_work || {})[id] || null, reason: 'SUGGESTED' });
  }
  if (d && d.resilience && d.resilience.recommended && chosen === 'RESILIENCE') {
    for (const id of d.resilience.recommended.added || []) {
      offerFor.set(id, { work: ((d.resilience.recommended.work) || {})[id] || null, reason: 'RESILIENCE' });
    }
  }
  const tight = !!(d && state === 'ENOUGH' && d.tightness && d.tightness.tight);

  const candidates = [];
  for (const id of ids) {
    const drv = byDriver.get(id);
    if (!drv) continue;
    const av = availBy.get(id) || null;
    const status = statusOf(av, { liveOffer: sentOnly(liveOffer(id)), liveSoft: sentOnly(live.get(id + '|SOFT_ASK')), assigned: assigned.has(id) });
    const canon = canonicalOf(av, { asked: status === 'ASKED' || status === 'WORK_OFFERED' });
    const ask = askBy.get(id) || null, bench = benchBy.get(id) || null;
    const stated = av && (av.requested_start || av.estimated_end) && String(av.response || '').toUpperCase() !== 'PENDING'
      ? { start: av.requested_start || null, end: av.estimated_end || null, end_is_hard: !!av.end_is_hard } : null;
    const answeredAt = av && av.responded_at ? av.responded_at : null;
    const ageDays = answeredAt ? Math.floor((now - Date.parse(answeredAt)) / 86400000) : null;

    /* USABLE AT ALL? Somebody whose stated hours put the work past the barn's 7 PM return is not a
       candidate for this day, and the reason is the owner's policy, said as such. */
    let usable = true, unusable = null;
    if (stated && stated.start && mins(stated.start) >= BARN_RETURN_MIN - 60) {
      usable = false;
      unusable = 'Not currently usable: HSF requires every route back at the barn by ' + clockWords(BARN_RETURN_MIN) +
        ', and ' + first(drv.display_name) + '’s hours start at ' + clockWords(mins(stated.start)) + '. That is an owner decision.';
    } else if (bench && bench.solved && bench.keeps_every_promise_with === false && stated && status !== 'WORK_CONFIRMED') {
      usable = false;
      unusable = first(drv.display_name) + '’s hours do not fit this day’s deliveries.';
    }

    const workPlan = (offerFor.get(id) || {}).work || (ask && ask.work) || (bench && bench.work) || (d && (d.crew_work || {})[id]) || null;
    const lo = liveOffer(id);
    const workTerms = lo ? { start: mins(lo.window_start), end: mins(lo.window_end), paid: lo.paid_minutes,
      pay_cents: lo.pay_cents, reloads: lo.reloads, deliveries: lo.deliveries }
      : (workPlan ? { start: clockMins(workPlan.starts_at), end: clockMins(workPlan.ends_at), paid: workPlan.paid_minutes,
          pay_cents: workPlan.pay_cents, reloads: workPlan.reloads, deliveries: workPlan.deliveries } : null);

    /* THE KIND OF ASK. */
    let type = 'NONE', typeWhy = null;
    if (status === 'UNAVAILABLE') typeWhy = 'Said no for this day. Not asked again unless the day changes.';
    else if (status === 'WORK_CONFIRMED' || status === 'ASSIGNED') typeWhy = null;
    else if (!usable) typeWhy = unusable;
    else if (offerFor.has(id)) {
      if (workTerms && workTerms.start !== null && workTerms.end !== null) type = 'WORK_OFFER';
      else typeWhy = 'Needed, but HSF has no shift for him yet. Staffing is updating.';
    }
    else if (tight && (status === 'NOT_ASKED' || status === 'ASKED' || status === 'UNSURE')) type = 'SOFT_ASK_CANDIDATE';

    const reconfirm = [];
    if (status === 'SOFT_AVAILABLE' && ageDays !== null && ageDays >= policy.RECONFIRM_AFTER_DAYS &&
        daysBetween(today, date) <= policy.RECONFIRM_WITHIN_DAYS) {
      reconfirm.push('He said this ' + ageDays + ' days ago. Worth a quick check.');
    }
    if (type === 'WORK_OFFER' && stated && workTerms) {
      if (stated.start && workTerms.start < mins(stated.start)) reconfirm.push('The work starts before the time he gave.');
      if (stated.end && workTerms.end > mins(stated.end)) reconfirm.push('The work runs past the time he gave.');
    }

    const why = offerFor.has(id)
      ? ({ REQUIRED: 'Needed to deliver every booked order.', SUGGESTED: 'In the cheaper plan you chose.',
           RESILIENCE: 'In the better-prepared plan you chose.' })[offerFor.get(id).reason]
      : (ask ? (state === 'SUGGESTED' ? 'Would make the day cheaper.' : 'Could cover the work.')
        : (bench ? (bench.preferred ? 'First wave' : 'On the bench') + (bench.past_routes ? ', has driven for HSF before.' : ', new to HSF routes.') : null));
    const truckBasis = (ask && ask.truck_basis) || (bench && bench.truck_basis) || null;

    candidates.push({
      driver_id: id, name: drv.display_name, first: first(drv.display_name),
      preferred: !!drv.preferred_group,
      phone: drv.phone || null, phone_ok: String(drv.phone || '').replace(/\D/g, '').length >= 10,
      status, status_words: STATUS_WORDS[status],
      soft: status === 'SOFT_AVAILABLE' || status === 'UNSURE',
      answered_at: answeredAt, answered_days_ago: ageDays,
      /* His own hours — not the shift he accepted, which reads back as the work below. */
      available_words: (status === 'WORK_CONFIRMED' || status === 'ASSIGNED') && av && av.commit_offer_id ? null
        : (stated ? windowWords(stated) : (status === 'SOFT_AVAILABLE' ? 'said yes, no hours given'
          : (status === 'CAN_DRIVE' ? 'all day' : null))),
      stated_window: stated, note: av ? av.note || null : null,
      why, usable, unusable,
      work: workTerms ? { starts: clockWords(workTerms.start), ends: clockWords(workTerms.end),
        paid_minutes: workTerms.paid, paid_words: durationWords(workTerms.paid), pay_cents: workTerms.pay_cents,
        deliveries: workTerms.deliveries, reloads: workTerms.reloads, estimated: true } : null,
      truck: truckWords(truckBasis, truckBy.get(id)), truck_basis: truckBasis,
      outreach_type: type === 'SOFT_ASK_CANDIDATE' ? 'SOFT_ASK' : type, type_why: typeWhy,
      live: lo || live.get(id + '|SOFT_ASK') || null,
      /* THE CONTRACT, for every screen that draws this driver (availability-state.mjs). */
      availability: canon, group: GROUP_OF[status] || 'NEEDS_ASKING',
      derived: { committed: canon.committed, assigned: assigned.has(id) },
      ask_text: askText({ name: drv.display_name, date }),
      message: type === 'WORK_OFFER'
        ? workOfferText({ name: drv.display_name, date, today, start: workTerms.start, end: workTerms.end })
        : (type === 'SOFT_ASK_CANDIDATE' ? softAskText({ name: drv.display_name, date, today }) : null),
      reconfirm,
      shift_changed: findingBy.has(id) ? { kind: findingBy.get(id).kind, words: findingWords(findingBy.get(id), drv.display_name),
        release_text: findingBy.get(id).kind === 'WORK_REMOVED' ? releaseText({ name: drv.display_name, date, today }) : null } : null
    });
  }

  /* Only the best few soft asks: a bench, not a blast. */
  let softLeft = policy.SOFT_ASKS_WHEN_TIGHT - candidates.filter((c) => c.status === 'SOFT_AVAILABLE').length;
  const benchOrder = ((d && d.bench) || []).map((b) => b.driver_id);
  candidates.sort((a, b) => (benchOrder.indexOf(a.driver_id) + 1 || 99) - (benchOrder.indexOf(b.driver_id) + 1 || 99));
  for (const c of candidates) {
    if (c.outreach_type !== 'SOFT_ASK') continue;
    if (softLeft > 0) softLeft--; else { c.outreach_type = 'NONE'; c.message = null; }
  }

  const RANK = { WORK_OFFER: 0, SOFT_ASK: 1 };
  const statusRank = { WORK_OFFERED: 1, WORK_CONFIRMED: 2, ASSIGNED: 2, CAN_DRIVE: 2, SOFT_AVAILABLE: 3, ASKED: 4, UNSURE: 5, NOT_ASKED: 6, UNAVAILABLE: 9 };
  /* The engine's own ranking breaks ties — it is who to ask first, not the alphabet. */
  const benchRank = (id) => { const i = benchOrder.indexOf(id); return i === -1 ? 99 : i; };
  candidates.sort((a, b) => ((RANK[a.outreach_type] ?? 5) - (RANK[b.outreach_type] ?? 5)) ||
    ((statusRank[a.status] ?? 7) - (statusRank[b.status] ?? 7)) || (benchRank(a.driver_id) - benchRank(b.driver_id)) ||
    ((b.preferred ? 1 : 0) - (a.preferred ? 1 : 0)) || String(a.name).localeCompare(String(b.name)));

  const confirmed = candidates.filter((c) => c.status === 'CAN_DRIVE' || c.status === 'WORK_CONFIRMED' || c.status === 'ASSIGNED').length;
  const offering = candidates.filter((c) => c.outreach_type === 'WORK_OFFER' || c.status === 'WORK_OFFERED');
  /* Still to send: copying the words is not sending them, so a copied-but-unsent ask is still to send. */
  const toText = candidates.filter((c) => (c.outreach_type === 'WORK_OFFER' || c.outreach_type === 'SOFT_ASK') && !(c.live && c.live.state === 'SENT'));
  const waiting = candidates.filter((c) => c.live && c.live.state === 'SENT');
  const groups = { NEEDS_ASKING: [], WAITING: [], CAN_DRIVE: [], CANNOT: [], MAYBE: [] };
  for (const c of candidates) (groups[c.group] || groups.NEEDS_ASKING).push(c.driver_id);
  /* HEADCOUNT ON A SWAP (OS1 review S2): the drivers a swap leaves home are not part of the day, so
     a swap of one for one needs as many drivers as are confirmed, not one more. */
  const swapOut = d && (d.mode === 'REPLACE' || d.mode === 'KEEP_OR_RELEASE')
    ? Number((d.swap && d.swap.out_n) ?? (d.replaces || []).length) || 0 : 0;
  const needed = d && d.state === 'REQUIRED' && d.required_more !== null
    ? Math.max(0, d.confirmed - swapOut) + d.required_more : null;

  /* LYLE'S LINE. No names, no texts: the answer, and whose move it is. */
  let lyle;
  if (!d || d.state === 'NO_DELIVERIES') lyle = null;
  else if (d.state === 'REQUIRED') {
    lyle = (needed !== null ? needed + (needed === 1 ? ' driver' : ' drivers') + ' needed · ' : 'More drivers needed · ') +
      confirmed + ' confirmed · ' + (offering.length
        ? 'Asking ' + offering.length + (offering.length === 1 ? ' driver.' : ' drivers.')
        : 'waiting on Bray.');
  } else if (d.state === 'SUGGESTED') {
    lyle = 'Staffing works · ' + confirmed + ' confirmed · a cheaper plan is waiting for a decision.';
  } else if (d.crew_truck_needed && d.crew_truck_needed.length) {
    /* NEVER "READY" ON A TRUCK HSF CANNOT PLAN (DP1): the plan needs him and cannot route him. */
    const who = d.crew_truck_needed.map((x) => first(String(x.name || '').replace(/^ZZ\s+/i, ''))).filter(Boolean).join(' and ') ||
      'A confirmed driver';
    lyle = who + (d.crew_truck_needed.length === 1 ? ' has' : ' have') + ' no truck HSF can plan with · ' + confirmed +
      ' confirmed · add the truck, or ask a driver who has one.';
  } else {
    lyle = 'Staffing ready · ' + confirmed + ' confirmed' + (tight ? ' · getting tight, line up a backup.' : '.');
  }

  return {
    date, updating: !!(staffing && !staffing.fresh), computed_at: staffing ? staffing.computed_at : null,
    state, words: d ? d.words : null, confirmed, needed, lyle, tight,
    choices: d ? {
      suggested: d.state === 'SUGGESTED' ? { chosen: chosen === 'SUGGESTED', saves_cents: d.saves_cents,
        drivers: (d.best_added || []).map((id) => (byDriver.get(id) || {}).display_name).filter(Boolean) } : null,
      resilience: d.resilience && d.resilience.recommended ? { chosen: chosen === 'RESILIENCE',
        extra_cents: d.resilience.recommended.extra_cents, premium_pct: d.resilience.recommended.premium_pct,
        benefits: d.resilience.recommended.benefits, says: d.resilience.recommended.says,
        drivers: (d.resilience.recommended.added || []).map((id) => (byDriver.get(id) || {}).display_name).filter(Boolean) } : null
    } : null,
    candidates, groups, feasibility,
    group_round: groupRound({ date, drivers, avail, offers, staffing, feasibility }),
    counts: { can_drive: groups.CAN_DRIVE.length, cannot: groups.CANNOT.length, maybe: groups.MAYBE.length,
      waiting: groups.WAITING.length, needs_asking: groups.NEEDS_ASKING.length },
    to_text: toText.length, waiting: waiting.length,
    shift_changes: candidates.filter((c) => c.shift_changed).length,
    sends_message: false
  };
}

/* ------------------------------------------------------------------ recording */

async function writeAvailability(db, date, driverId, fields, ts) {
  const cur = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`)
    .bind(date, driverId).first();
  const v = (k) => (fields[k] !== undefined ? fields[k] : (cur ? cur[k] : null));
  /* WHO GAVE THE FINISH (ST1, 0079) follows the finish: a write that sets an end says whose it is, a
     write that leaves the end alone leaves the basis alone, and no end has no basis. */
  const basis = fields.estimated_end !== undefined
    ? (fields.estimated_end ? (fields.end_basis || null) : null)
    : (cur && cur.estimated_end ? (cur.end_basis || null) : null);
  if (!cur) {
    await db.prepare(
      `INSERT INTO driver_availability (id, driver_id, delivery_date, requested_start, estimated_end, end_is_hard, response,
         responded_at, source, note, soft_level, commit_offer_id, end_basis, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId('avl'), driverId, date, v('requested_start'),
      v('estimated_end'), v('end_is_hard') ? 1 : 0, v('response') || 'PENDING', v('responded_at'), v('source') || 'DIRECT',
      v('note'), v('soft_level'), v('commit_offer_id'), basis, ts, ts).run();
  } else {
    await db.prepare(
      `UPDATE driver_availability SET requested_start = ?, estimated_end = ?, end_is_hard = ?, response = ?, responded_at = ?,
              source = ?, note = ?, soft_level = ?, commit_offer_id = ?, end_basis = ?, updated_at = ? WHERE id = ?`)
      .bind(v('requested_start'), v('estimated_end'), v('end_is_hard') ? 1 : 0, v('response'), v('responded_at'),
        v('source'), v('note'), v('soft_level'), v('commit_offer_id'), basis, ts, cur.id).run();
  }
  return cur;
}

export class OutreachError extends Error { constructor(code, message, extra) { super(message); this.code = code; this.extra = extra || {}; } }

/* One recorded action. Returns what changed; the caller refreshes staffing afterwards.
 *
 * WHO DID IT IS NOT ALWAYS BRAY (LC1). Every action here used to be audited as OPERATOR, which was
 * true while the only way into this function was Bray's screen. A driver answering on his own phone
 * goes through this same call — one writer, one vocabulary — so the audit log has to be able to say
 * so. `actor_type` carries that, and it defaults to OPERATOR so no existing caller changes meaning.
 * An answer a driver gave for himself and an answer Bray typed for him are the same row, and the
 * log is the only place that difference survives.
 *
 * `stated` says the answer is structured already — somebody pressed a button and typed a time,
 * rather than repeating a sentence for this code to interpret. Nothing is inferred from prose in
 * that case. It defaults to false, which is every existing caller. */
export async function recordOutreach(db, { date, driver_id: driverId, action, kind = null, text = null, answer = null,
                                            said = null, start = null, end = null, end_is_hard: hardIn = null,
                                            am_pm: ampm = null, option = null, confirm_release = false,
                                            actor = 'operator', actor_type: actorType = 'OPERATOR',
                                            stated = false, scope = null,
                                            source = 'DIRECT', today = businessToday() }) {
  const ts = nowIso();
  if (action === 'choose') {
    if (!['SUGGESTED', 'RESILIENCE', null].includes(option)) throw new OutreachError('BAD_OPTION', 'option must be SUGGESTED or RESILIENCE');
    await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind('staffing_choice:' + date, JSON.stringify({ option, at: ts, by: actor }), ts, actor).run();
    await audit(db, { actorType, actorId: actor, action: 'STAFFING_PLAN_CHOSEN', entityType: 'delivery_day',
      entityId: date, after: { option } });
    return { chosen: option };
  }
  /* WHAT WOULD THIS SAVE AS? (availability-truth-1) The owner types what the driver said and is shown how
     it was read BEFORE anything is written: "Saved as: CAN DRIVE, all day". Nothing is saved here. */
  if (action === 'read') {
    const r = readFreeText(text || said || '');
    return { read: r, saved_as: r.saved_as, state: r.state, window: r.window, understood: r.understood,
      needs_am_pm: r.needs_am_pm, saves_nothing: true };
  }
  /* I SENT IT FOR A GROUP TEXT (owner rule 2026-10-11): one tap records that the owner sent the one group text to
     everyone on that list, so each of them is ASKED. Copying or opening Google Voice records nothing. The server
     builds the list itself (never a client's), so a NO or an inactive driver can never be marked asked. */
  if (action === 'group_sent') {
    const sc = String(scope || '').toUpperCase();
    if (!['TEAM', 'EVERYONE'].includes(sc)) throw new OutreachError('BAD_SCOPE', 'scope must be TEAM or EVERYONE');
    const gv = await outreachView(db, date, { today });
    const g = gv.group_round[sc.toLowerCase()];
    if (sc === 'EVERYONE' && !g.offered) throw new OutreachError('NOT_SHORT', 'Everyone else is asked only when the team has been asked and the day is still short.');
    if (!g.recipients.length) throw new OutreachError('NOBODY_TO_ASK', 'There is nobody on that list.');
    for (const r of g.recipients) {
      const cur = await db.prepare(`SELECT id FROM driver_outreach WHERE delivery_date = ? AND driver_id = ? AND kind = 'SOFT_ASK'
        AND state IN ('COPIED','SENT')`).bind(date, r.driver_id).first();
      if (cur) {
        await db.prepare(`UPDATE driver_outreach SET state = 'SENT', message_text = ?, reason = ?, sent_at = COALESCE(sent_at, ?) WHERE id = ?`)
          .bind(g.message, GROUP_REASON[sc], ts, cur.id).run();
      } else {
        await db.prepare(`INSERT INTO driver_outreach (id, driver_id, delivery_date, kind, state, message_text, reason, created_by,
            created_at, copied_at, sent_at) VALUES (?, ?, ?, 'SOFT_ASK', 'SENT', ?, ?, ?, ?, ?, ?)`)
          .bind(newId('dox'), r.driver_id, date, g.message, GROUP_REASON[sc], actor, ts, ts, ts).run();
      }
    }
    await audit(db, { actorType, actorId: actor, action: 'OUTREACH_GROUP_SENT', entityType: 'delivery_day', entityId: date,
      after: { date, scope: sc, drivers: g.recipients.map((r) => r.driver_id) } });
    return { state: 'SENT', scope: sc, recipients: g.recipients.length, message_sent_by_hsf: false };
  }
  if (!driverId) throw new OutreachError('DRIVER_REQUIRED', 'driver_id is required');
  const view = await outreachView(db, date, { today });
  const c = view.candidates.find((x) => x.driver_id === driverId) ||
    { driver_id: driverId, status: 'NOT_ASKED', outreach_type: 'NONE', work: null };

  if (action === 'copied' || action === 'sent') {
    if (!['SOFT_ASK', 'WORK_OFFER'].includes(kind)) throw new OutreachError('BAD_KIND', 'kind must be SOFT_ASK or WORK_OFFER');
    if (kind === 'WORK_OFFER' && (!c.work || c.outreach_type !== 'WORK_OFFER') && !(c.live && c.live.kind === 'WORK_OFFER')) {
      throw new OutreachError('NO_WORK_TO_OFFER', 'There is no work in the current plan to offer this driver.');
    }
    const cur = await db.prepare(`SELECT * FROM driver_outreach WHERE delivery_date = ? AND driver_id = ? AND kind = ?
      AND state IN ('COPIED','SENT')`).bind(date, driverId, kind).first();
    const terms = kind === 'WORK_OFFER' && c.work ? c.work : null;
    if (!cur) {
      await db.prepare(`INSERT INTO driver_outreach (id, driver_id, delivery_date, kind, state, message_text, window_start, window_end,
          paid_minutes, pay_cents, deliveries, reloads, truck_basis, reason, created_by, created_at, copied_at, sent_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId('dox'), driverId, date, kind,
        action === 'sent' ? 'SENT' : 'COPIED', text || c.message || c.ask_text || null,
        terms ? hhmm(clockMins(terms.starts)) : null, terms ? hhmm(clockMins(terms.ends)) : null,
        terms ? terms.paid_minutes : null, terms ? terms.pay_cents : null, terms ? terms.deliveries : null,
        terms ? terms.reloads : null, c.truck_basis || null, view.state === 'REQUIRED' ? 'REQUIRED' : (view.tight ? 'GETTING_TIGHT' : 'BRAY_CHOICE'),
        actor, ts, ts, action === 'sent' ? ts : null).run();
    } else {
      await db.prepare(`UPDATE driver_outreach SET state = ?, message_text = COALESCE(?, message_text), sent_at = COALESCE(sent_at, ?)
        WHERE id = ?`).bind(action === 'sent' ? 'SENT' : cur.state, text, action === 'sent' ? ts : null, cur.id).run();
    }
    await audit(db, { actorType, actorId: actor, action: 'OUTREACH_' + action.toUpperCase(),
      entityType: 'driver', entityId: driverId, after: { date, kind } });
    return { state: action === 'sent' ? 'SENT' : 'COPIED', message_sent_by_hsf: false };
  }

  if (action === 'answer') {
    let ans = String(answer || '').toUpperCase();
    /* NO BUTTON, JUST WORDS (availability-truth-1): the free-text rule decides. */
    if (!ans) {
      const rd = readFreeText(said || text || '');
      if (!rd.state) throw new OutreachError('BAD_ANSWER', 'Say what the driver said, or pick YES, NO or MAYBE.');
      ans = rd.state === 'CAN_DRIVE' ? 'YES' : (rd.state === 'CANNOT_DRIVE' ? 'NO' : 'MAYBE');
    }
    if (!['YES', 'NO', 'MAYBE'].includes(ans)) throw new OutreachError('BAD_ANSWER', 'answer must be YES, NO or MAYBE');
    const liveRow = await db.prepare(`SELECT * FROM driver_outreach WHERE delivery_date = ? AND driver_id = ?
      AND state IN ('COPIED','SENT') ORDER BY CASE kind WHEN 'WORK_OFFER' THEN 0 ELSE 1 END LIMIT 1`).bind(date, driverId).first();
    const k = kind || (liveRow ? liveRow.kind : (c.outreach_type === 'WORK_OFFER' ? 'WORK_OFFER' : 'SOFT_ASK'));
    const prev = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`).bind(date, driverId).first();
    /* WHO SAID IT: the driver's own phone, the owner relaying a message, or the owner's own tap. */
    const src = source === 'DRIVER_APP' ? 'DRIVER_APP' : (said ? 'IMPORTED_MESSAGE' : 'OWNER');
    let offerId = liveRow && liveRow.kind === 'WORK_OFFER' ? liveRow.id : null;
    let written;

    if (k === 'WORK_OFFER' && ans === 'YES') {
      /* ACCEPTING THIS WORK: the exact terms he was offered, never a generic yes. */
      let terms = liveRow && liveRow.kind === 'WORK_OFFER'
        ? { start: liveRow.window_start, end: liveRow.window_end } : null;
      if (!terms && c.work && c.outreach_type === 'WORK_OFFER') {
        terms = { start: hhmm(clockMins(c.work.starts)), end: hhmm(clockMins(c.work.ends)) };
        offerId = newId('dox');
        await db.prepare(`INSERT INTO driver_outreach (id, driver_id, delivery_date, kind, state, message_text, window_start, window_end,
            paid_minutes, pay_cents, deliveries, reloads, truck_basis, reason, created_by, created_at)
          VALUES (?, ?, ?, 'WORK_OFFER', 'SENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(offerId, driverId, date, c.message || null,
          terms.start, terms.end, c.work.paid_minutes, c.work.pay_cents, c.work.deliveries, c.work.reloads, c.truck_basis || null,
          view.state === 'REQUIRED' ? 'REQUIRED' : 'BRAY_CHOICE', actor, ts).run();
      }
      if (!terms) throw new OutreachError('NO_OFFER', 'There is no work offer to accept. Record availability instead.');
      /* ACCEPTING WORK DOES NOT REWRITE WHAT HE SAID HE COULD DO (ST1). His general availability —
         "from 06:00", "must be done by 12:40" — stays exactly as he gave it, and the offer he accepted
         is kept as its own fact (commit_offer_id → the offer's window). The planner reads both through
         effectiveWindow: never earlier than the offer's start, never past the earlier of his own limit
         and the offer's end plus the grace. Only when the row holds no hours of his own (none at all,
         or the group round's template on an unanswered row) are the offer's terms written in, so every
         screen still has hours to show. */
      const ownHours = !!(prev && (prev.requested_start || prev.estimated_end) &&
        (String(prev.response || '').toUpperCase() !== 'PENDING' || (prev.end_is_hard && prev.estimated_end)));
      written = await recordAnswer(db, { date, driverId, state: 'CAN_DRIVE', text: said, source: src, legacySource: source,
        actor, actorType, now: ts, acceptOffer: { offerId, terms, keepOwnHours: ownHours } });
    } else {
      let state = ans === 'YES' ? 'CAN_DRIVE' : (ans === 'NO' ? 'CANNOT_DRIVE' : 'MAYBE');
      let window = null;
      if (state !== 'CANNOT_DRIVE') {
        if (stated) {
          /* A STRUCTURED ANSWER, FROM A PERSON WHO CHOSE IT (LC1). Somebody pressed a button and typed
             a time; there is no sentence to interpret, so nothing is inferred: the level comes from
             which button he pressed, the hours are the ones he typed, and an end time is an estimate
             unless he said it was hard. */
          window = { start: start || null, end: end || null, end_is_hard: !!hardIn };
        } else {
          /* A SENTENCE: whatever hours it gave, structured where routing needs structure. */
          const read = readAvailability(said || '');
          if (read.needs_am_pm && !ampm && !start) {
            throw new OutreachError('NEEDS_AM_PM', 'Was that morning or evening?', { read });
          }
          let s = start || read.start, e = end || read.end;
          if (read.needs_am_pm && ampm === 'PM') {
            if (s && mins(s) < 12 * 60) s = hhmm(mins(s) + 12 * 60);
            if (e && mins(e) < 12 * 60) e = hhmm(mins(e) + 12 * 60);
          }
          window = { start: s || null, end: e || null, end_is_hard: hardIn !== null ? !!hardIn : !!e };
        }
        window.whole_day = state === 'CAN_DRIVE' && !window.start && !window.end;
      }
      written = await recordAnswer(db, { date, driverId, state, window, text: said, source: src, legacySource: source,
        actor, actorType, now: ts });
    }
    if (!liveRow && offerId === null) {
      /* An answer without a recorded ask (he replied to a call or a group message): kept as a record. */
      await db.prepare(`INSERT INTO driver_outreach (id, driver_id, delivery_date, kind, state, answer, answer_said, created_by,
          created_at, answered_at) VALUES (?, ?, ?, ?, 'ANSWERED', ?, ?, ?, ?, ?)`)
        .bind(newId('dox'), driverId, date, k, ans, said || null, actor, ts, ts).run();
    } else if (offerId !== null && !(liveRow && liveRow.id === offerId)) {
      await db.prepare(`UPDATE driver_outreach SET state = 'ANSWERED', answer = ?, answer_said = ?, answered_at = ? WHERE id = ?`)
        .bind(ans, said || null, ts, offerId).run();
    }
    /* A DRIVER WHO COULD DRIVE AND NO LONGER CAN is raised at once, not at the next refresh. The owner's
       own tap is not news to him; a driver's answer, or a message he relays, is. */
    if (written.commitment_changed && src !== 'OWNER') {
      const near = daysBetween(today, date) <= 7;
      await raiseMany(db, [{ type: 'DRIVER_COMMITMENT_CHANGED', entityType: 'driver_day', entityId: date + '|' + driverId,
        urgency: near ? 'CRITICAL' : 'HIGH',
        summary: first(c.name || '') + ' changed plans for ' + dayPhrase(date, today).replace(/^on /, ''),
        detail: 'He had said he could drive. Staffing is being worked out again; check TODAY for who else is needed.' }]);
    }
    await audit(db, { actorType, actorId: actor, action: 'OUTREACH_ANSWER_' + ans, entityType: 'driver',
      entityId: driverId, after: { date, kind: k, answer: ans, source: src } });
    const stored = written.stored || {};
    const after = { ...(prev || {}), ...stored };
    return { status: statusOf(after), kind: k, answer: ans, state: written.state, saved_as: written.saved_as || null,
      override: !!written.override,
      window: stored.requested_start || stored.estimated_end
        ? { start: stored.requested_start || null, end: stored.estimated_end || null, end_is_hard: !!stored.end_is_hard } : null };
  }

  if (action === 'withdraw') {
    const liveRow = await db.prepare(`SELECT * FROM driver_outreach WHERE delivery_date = ? AND driver_id = ? AND kind = 'WORK_OFFER'
      AND state IN ('COPIED','SENT')`).bind(date, driverId).first();
    const prev = await db.prepare(`SELECT * FROM driver_availability WHERE delivery_date = ? AND driver_id = ?`).bind(date, driverId).first();
    if (prev && String(prev.response).toUpperCase() === 'YES' && prev.commit_offer_id) {
      /* TAKING BACK ACCEPTED WORK needs Bray to say so, in so many words. */
      if (!confirm_release) throw new OutreachError('CONFIRM_RELEASE', 'He accepted this work. Releasing him needs confirm_release.');
      await writeAvailability(db, date, driverId, { response: 'MAYBE', soft_level: 'AVAILABLE', commit_offer_id: null,
        note: ((prev.note ? prev.note + ' ' : '') + '(Work released by ' + actor + ' on ' + businessDate(ts) + '.)').trim() }, ts);
      await db.prepare(`UPDATE driver_outreach SET withdrawn_at = ? WHERE id = ?`).bind(ts, prev.commit_offer_id).run();
    }
    if (liveRow) await db.prepare(`UPDATE driver_outreach SET state = 'WITHDRAWN', withdrawn_at = ? WHERE id = ?`).bind(ts, liveRow.id).run();
    await audit(db, { actorType, actorId: actor, action: 'OUTREACH_WITHDRAWN', entityType: 'driver', entityId: driverId, after: { date } });
    return { withdrawn: true, release_text: releaseText({ name: c.name || '', date, today }) };
  }
  throw new OutreachError('BAD_ACTION', 'action must be copied, sent, answer, withdraw or choose');
}

/* ------------------------------------------------------------------ Bray's cards */

/* ONE OUTREACH CARD PER DAY FOR BRAY, and one card per confirmed driver whose shift moved. Raised,
   updated and closed here only, from the stored answer — never a solve. */
export async function syncOutreachObligations(db, date, { today = businessToday() } = {}) {
  const view = await outreachView(db, date, { today });
  const raise = [], close = [];
  const toText = view.candidates.filter((c) => (c.outreach_type === 'WORK_OFFER' || c.outreach_type === 'SOFT_ASK') && !(c.live && c.live.state === 'SENT'));
  if (toText.length) {
    const offers = toText.filter((c) => c.outreach_type === 'WORK_OFFER');
    raise.push({ type: 'DRIVER_OUTREACH', entityType: 'delivery_day', entityId: date,
      urgency: offers.length ? 'HIGH' : 'NORMAL',
      summary: (offers.length ? 'Offer work to ' : 'Check who could drive: ') + toText.map((c) => c.first).join(', ') +
        ' — ' + date,
      detail: offers.length
        ? 'Real work from the current plan. The text is written; you send it, then record what they say.'
        : 'Nothing is booked for them yet. Ask whether they could drive if needed; HSF does not promise work.' });
  } else if (view.state === 'REQUIRED' && view.groups.NEEDS_ASKING.length && !view.groups.WAITING.length) {
    /* The day needs another driver and nobody has been asked: the card is there even when the engine has
       no shift to quote, so CONTACT DRIVERS is always one tap away from the shortage. It clears itself
       the moment someone is asked (I SENT IT) or enough drivers say yes. */
    const names = view.groups.NEEDS_ASKING.map((id) => view.candidates.find((c) => c.driver_id === id))
      .filter((c) => c && c.usable !== false).slice(0, 3).map((c) => c.first);
    if (names.length) raise.push({ type: 'DRIVER_OUTREACH', entityType: 'delivery_day', entityId: date, urgency: 'HIGH',
      summary: 'Ask who can drive: ' + names.join(', ') + ' — ' + date,
      detail: 'The day needs another driver and nobody has been asked. The words are written; you send them, then tap I SENT IT.' });
    else close.push({ type: 'DRIVER_OUTREACH', entityType: 'delivery_day', entityId: date, evidence: 'NOTHING_TO_SEND' });
  } else close.push({ type: 'DRIVER_OUTREACH', entityType: 'delivery_day', entityId: date, evidence: 'NOTHING_TO_SEND' });

  const changedIds = new Set();
  for (const c of view.candidates) {
    if (!c.shift_changed) continue;
    changedIds.add(c.driver_id);
    raise.push({ type: 'DRIVER_SHIFT_CHANGED', entityType: 'driver_day', entityId: date + '|' + c.driver_id,
      urgency: c.shift_changed.kind === 'WORK_REMOVED' ? 'HIGH' : 'NORMAL',
      summary: c.first + '’s confirmed shift changed — ' + date, detail: c.shift_changed.words });
  }
  const { results: open = [] } = await db.prepare(`SELECT entity_id FROM operator_obligations
    WHERE type = 'DRIVER_SHIFT_CHANGED' AND completed_at IS NULL AND entity_id LIKE ?`).bind(date + '|%').all().catch(() => ({ results: [] }));
  for (const o of open) {
    const id = String(o.entity_id).split('|')[1];
    if (!changedIds.has(id)) close.push({ type: 'DRIVER_SHIFT_CHANGED', entityType: 'driver_day', entityId: o.entity_id, evidence: 'SHIFT_BACK_IN_LINE' });
  }
  /* A CONFIRMED DRIVER WHO CHANGED PLANS stays in front of Bray until the day is covered again (the
     current answer is not REQUIRED) or he confirms again — not merely until staffing recomputes. */
  {
    const { results: changed = [] } = await db.prepare(`SELECT entity_id FROM operator_obligations
      WHERE type = 'DRIVER_COMMITMENT_CHANGED' AND completed_at IS NULL AND entity_id LIKE ?`).bind(date + '|%').all().catch(() => ({ results: [] }));
    for (const o of changed) {
      const id = String(o.entity_id).split('|')[1];
      const c = view.candidates.find((x) => x.driver_id === id);
      const reconfirmed = c && (c.status === 'CAN_DRIVE' || c.status === 'WORK_CONFIRMED' || c.status === 'ASSIGNED');
      const covered = !view.updating && view.state && view.state !== 'REQUIRED';
      if (reconfirmed || covered) {
        close.push({ type: 'DRIVER_COMMITMENT_CHANGED', entityType: 'driver_day', entityId: o.entity_id,
          evidence: reconfirmed ? 'DRIVER_CONFIRMED_AGAIN' : 'DAY_COVERED' });
      }
    }
  }
  /* LYLE'S STAFFING CARD SAYS WHERE THINGS STAND, not who to text (texting drivers is Bray's). */
  if (view.lyle && (view.state === 'REQUIRED' || view.state === 'SUGGESTED' || view.tight)) {
    const { results: card = [] } = await db.prepare(`SELECT urgency, summary FROM operator_obligations
      WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).bind(date).all().catch(() => ({ results: [] }));
    if (card[0]) raise.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: date,
      urgency: card[0].urgency, summary: card[0].summary, detail: view.lyle });
  }
  if (close.length) await dischargeMany(db, close);
  if (raise.length) await raiseMany(db, raise);
  return { raised: raise.length, closed: close.length };
}
