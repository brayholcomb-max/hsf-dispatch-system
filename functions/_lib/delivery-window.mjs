/* ONE VALIDATOR FOR THE DELIVERY WINDOW (5.0H.58, Phase 2).

   WHAT WAS WRONG. 5.0H.57A replaced the MORNING / AFTERNOON dropdown with two
   real times — "Not before" and "Not after" — and wrote them to
   `time_commitment`, the field the planner reads. It never checked them
   against each other. "Not before 9:00 PM, not after 1:00 PM" saved without
   complaint as `9:00pm-1:00pm`; parseCommitment() then read that as UNKNOWN
   (a window that closes before it opens), commitmentInterval() returned null,
   and the planner built the day as though the customer had said nothing.

   So the contradiction was accepted at the door and thrown away in the back.
   The order card showed a promise. The route knew of no promise. Nobody was
   told.

   THE RULE, in one place, for every path that writes or plans a window:

     Not before   = the EARLIEST the driver may arrive.
     Not after    = the LATEST the delivery may be FINISHED — except on a window six hours or wider (the website's
                    day-long availability, 8-6), where it is the latest the driver may ARRIVE (planner-fit-1, owner
                    2026-10-24; the one rule is commitments.mjs measuresOf / finishLimit).
     Both given   = latest must be strictly later than earliest, and far
                    enough later to fit the estimated service.
     Equal        = invalid. A delivery takes time.
     Reversed     = invalid. Say so; never swap them, never roll the end into
                    tomorrow. HSF delivers on one day, in America/New_York,
                    and a window never crosses midnight.
     One-sided    = valid, as long as any delivery time is left in the
                    operating day (6:00 AM to 8:00 PM).
     Words        = a customer's own sentence that this validator does not
                    understand is not malformed — it is theirs, and it is kept
                    as words. It is only a promise if parseCommitment reads
                    one out of it, and then that promise is checked here too.

   Nothing here knows about the database or the screen. Callers ask, get a
   verdict and a sentence, and act: an API refuses with the sentence, the
   Operator form puts it beside the box, the planner refuses to build on it,
   approval refuses to send it. */

import { parseCommitment, OPERATING_DAY_START, OPERATING_DAY_END } from './commitments.mjs';
import { serviceMinutesFor, serviceMinutesForItems, defaultAssumptions }
  from './optimizer/adapter.mjs';

export const WINDOW_TIMEZONE = 'America/New_York';

/* The shapes this app writes, and the loose forms a person types into the
   same boxes' free-text fallback. Meridiem is optional on either side. */
const T = '(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?';
const RANGE_RE = new RegExp('^\\s*(?:between\\s+)?' + T +
  '\\s*(?:-|–|—|to|and|until|till|through)\\s*' + T + '\\s*$', 'i');
const AFTER_RE = new RegExp('^\\s*(?:after|from|not before|no earlier than|starting)\\s+' +
  T + '\\s*$', 'i');
const BEFORE_RE = new RegExp('^\\s*(?:before|by|not after|no later than|until|till)\\s+' +
  T + '\\s*$', 'i');

const meridiemOf = (s) => {
  const m = String(s || '').toLowerCase().replace(/\./g, '');
  return m === 'am' || m === 'pm' ? m : null;
};

/* The same bare-hour rule commitments.mjs uses: 8 through 11 is morning,
   everything else somebody would say about a firewood delivery is afternoon
   or evening. Stated once here so the validator and the parser cannot disagree
   about "between 7 and 8". */
const assumeMeridiem = (hour) => (hour >= 8 && hour <= 11 ? 'am' : 'pm');

function toMinutes(h, m, ap, borrowed) {
  const hour = Number(h);
  const minute = m === undefined || m === null || m === '' ? 0 : Number(m);
  if (!isFinite(hour) || !isFinite(minute) || minute < 0 || minute > 59) return null;
  const given = meridiemOf(ap);
  if (given || borrowed) {
    if (hour < 1 || hour > 12) return null;
    const mer = given || borrowed;
    let hh = hour % 12;
    if (mer === 'pm') hh += 12;
    return hh * 60 + minute;
  }
  /* 24-hour clock, as an <input type="time"> produces it. */
  if (hour >= 0 && hour <= 23 && m !== undefined && m !== null && m !== '' && hour > 12) {
    return hour * 60 + minute;
  }
  if (hour === 0) return minute;
  if (hour > 12) return hour <= 23 ? hour * 60 + minute : null;
  const mer = assumeMeridiem(hour);
  let hh = hour % 12;
  if (mer === 'pm') hh += 12;
  return hh * 60 + minute;
}

/* ---- WORDS ---------------------------------------------------------- */

export function clockWords(mins) {
  if (mins === null || mins === undefined || !isFinite(mins)) return '';
  const total = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60), m = total % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return hh + ':' + String(m).padStart(2, '0') + ' ' + ampm;
}

/* "1 PM" rather than "1:00 PM" — the way a person says it back. */
export function shortWords(mins) {
  const w = clockWords(mins);
  return w.replace(/:00 /, ' ');
}

/* The canonical text this app stores — the one shape parseCommitment reads
   exactly the way it was meant. Lower-case meridiem, no spaces, a hyphen. */
const canon = (mins) => {
  const total = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60), m = total % 60;
  const ampm = h >= 12 ? 'pm' : 'am';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return hh + ':' + String(m).padStart(2, '0') + ampm;
};

export function canonicalWindowText(start, end) {
  const a = start === null || start === undefined ? null : start;
  const b = end === null || end === undefined ? null : end;
  if (a !== null && b !== null) return canon(a) + '-' + canon(b);
  if (a !== null) return 'after ' + canon(a);
  if (b !== null) return 'before ' + canon(b);
  return null;
}

export function windowPreview(kind, start, end, raw) {
  if (kind === 'WINDOW') return 'Deliver between ' + clockWords(start) + ' and ' + clockWords(end);
  if (kind === 'AFTER') return 'Deliver after ' + clockWords(start);
  if (kind === 'BEFORE') return 'Deliver before ' + clockWords(end);
  if (kind === 'WORDS') return 'As the customer put it: “' + String(raw || '').trim() + '”';
  return 'Any time that day';
}

/* ---- SERVICE TIME --------------------------------------------------- */

/* How long the delivery itself takes, from the same model the planner uses,
   so "long enough for service" here means the same thing it means on the
   route. Any of these may be missing; the check is skipped when nothing is
   known, never guessed. */
export function estimatedServiceMinutes(opts = {}) {
  if (opts.service_minutes !== undefined && opts.service_minutes !== null &&
      isFinite(Number(opts.service_minutes)) && Number(opts.service_minutes) > 0) {
    return Math.round(Number(opts.service_minutes));
  }
  const a = defaultAssumptions();
  const items = Array.isArray(opts.items) ? opts.items.filter((i) => i && i.package) : [];
  if (items.length) {
    try {
      const m = serviceMinutesForItems(items, opts.service, a, opts.standards || null);
      if (m !== null && m !== undefined && isFinite(m)) return m;
    } catch { /* fall through to the package rule */ }
  }
  if (opts.package && String(opts.package).toUpperCase() !== 'MIXED') {
    try { return serviceMinutesFor(opts.package, opts.service, a); } catch { /* no estimate */ }
  }
  return null;
}

/* ---- THE VERDICT ---------------------------------------------------- */

const roundUp5 = (m) => Math.ceil(m / 5) * 5;

function refuse(code, field, says, raw, extra) {
  return { ok: false, code, field, says, text: raw, canonical: null, preview: null,
           start: null, end: null, kind: code, ...(extra || {}) };
}

function accept(kind, start, end, raw, serviceMinutes) {
  const canonical = kind === 'WORDS' || kind === 'NONE' ? (raw || null) : canonicalWindowText(start, end);
  return { ok: true, code: 'OK', field: null, says: null, kind,
           text: raw || null, canonical, start, end,
           preview: windowPreview(kind, start, end, raw),
           service_minutes: serviceMinutes === undefined ? null : serviceMinutes };
}

/* Read a typed pair (24-hour "HH:MM" from <input type="time">, or the words a
   person wrote) into minutes from midnight. */
function readPair(from, to) {
  const f = String(from || '').trim(), t = String(to || '').trim();
  const one = (s) => {
    if (!s) return null;
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(s);
    if (!m) return undefined;              // not a time at all
    return toMinutes(m[1], m[2], m[3]);
  };
  return { start: one(f), end: one(t) };
}

/* The core check on two minute values (either may be null). */
function judge(start, end, raw, opts) {
  const need = estimatedServiceMinutes(opts);
  const dayStart = OPERATING_DAY_START, dayEnd = OPERATING_DAY_END;

  if (start !== null && end !== null) {
    if (end === start) {
      return refuse('EQUAL', 'to',
        'Latest time must be after earliest time. Both are ' + shortWords(start) +
        ' — a delivery needs time between them.', raw, { start, end });
    }
    if (end < start) {
      const a = shortWords(end), b = shortWords(start);
      return refuse('REVERSED', 'to',
        'Latest time must be after earliest time. For ' + a + '–' + b +
        ', enter ' + a + ' first.', raw, { start, end });
    }
    if (need !== null && (end - start) < need) {
      const suggest = roundUp5(start + need);
      return refuse('TOO_SHORT', 'to',
        'That leaves ' + (end - start) + ' minutes, and this delivery takes about ' +
        need + ' minutes. Make the latest time ' + shortWords(suggest) + ' or later.',
        raw, { start, end, service_minutes: need, suggested_end: suggest });
    }
    return accept('WINDOW', start, end, raw, need);
  }

  if (start !== null) {
    if (start >= dayEnd) {
      return refuse('OUTSIDE_DAY', 'from',
        'After ' + shortWords(start) + ' leaves no delivery time that day. HSF delivers ' +
        'between ' + shortWords(dayStart) + ' and ' + shortWords(dayEnd) + '.', raw, { start });
    }
    if (need !== null && (dayEnd - start) < need) {
      return refuse('TOO_SHORT', 'from',
        'After ' + shortWords(start) + ' leaves ' + (dayEnd - start) + ' minutes before ' +
        shortWords(dayEnd) + ', and this delivery takes about ' + need + ' minutes. ' +
        'Choose an earlier time.', raw, { start, service_minutes: need });
    }
    return accept('AFTER', start, null, raw, need);
  }

  if (end !== null) {
    if (end <= dayStart) {
      return refuse('OUTSIDE_DAY', 'to',
        'Before ' + shortWords(end) + ' leaves no delivery time that day. HSF delivers ' +
        'between ' + shortWords(dayStart) + ' and ' + shortWords(dayEnd) + '.', raw, { end });
    }
    if (need !== null && (end - dayStart) < need) {
      return refuse('TOO_SHORT', 'to',
        'Before ' + shortWords(end) + ' leaves ' + (end - dayStart) + ' minutes after ' +
        shortWords(dayStart) + ', and this delivery takes about ' + need + ' minutes. ' +
        'Choose a later time.', raw, { end, service_minutes: need });
    }
    return accept('BEFORE', null, end, raw, need);
  }

  return accept('NONE', null, null, null, need);
}

/* VALIDATE A PAIR OF TYPED TIMES — what the Operator form has in its two
   boxes. `from`/`to` are "HH:MM" (24-hour) or blank. */
export function validateWindowPair(from, to, opts = {}) {
  const p = readPair(from, to);
  if (p.start === undefined) {
    return refuse('NOT_A_TIME', 'from', 'That is not a time. Use the clock, e.g. 1:00 PM.', null);
  }
  if (p.end === undefined) {
    return refuse('NOT_A_TIME', 'to', 'That is not a time. Use the clock, e.g. 9:00 PM.', null);
  }
  const raw = canonicalWindowText(p.start, p.end);
  return judge(p.start, p.end, raw, opts);
}

/* VALIDATE STORED OR TYPED TEXT — what an API body, an import row, an order
   row or the planner is holding. */
export function validateDeliveryWindow(text, opts = {}) {
  const raw = String(text === null || text === undefined ? '' : text).trim();
  if (!raw) return accept('NONE', null, null, null, estimatedServiceMinutes(opts));

  /* The shapes this app writes and the loose forms people type. These are
     read by hand so a reversed pair is SEEN as reversed, rather than being
     handed to parseCommitment — which correctly refuses to believe a window
     that closes before it opens, and so cannot tell us that one was typed. */
  let m = RANGE_RE.exec(raw);
  if (m) {
    const ap1 = meridiemOf(m[3]), ap2 = meridiemOf(m[6]);
    /* "1-9pm": the first side borrows the second's meridiem when it has none
       and that reading keeps the order a person meant. */
    let start = toMinutes(m[1], m[2], m[3], !ap1 && ap2 ? ap2 : null);
    const end = toMinutes(m[4], m[5], m[6]);
    if (start !== null && end !== null && !ap1 && ap2 && start > end) {
      const alt = toMinutes(m[1], m[2], null);
      if (alt !== null && alt < end) start = alt;
    }
    if (start === null || end === null) {
      return refuse('NOT_A_TIME', 'from',
        'Could not read “' + raw + '” as two times. Use the clock, e.g. 1:00 PM and 9:00 PM.', raw);
    }
    /* "between 7 and 8" with no AM or PM anywhere: the bare-hour rule reads 7
       as evening and 8 as morning, which is a window that closes before it
       opens — but the person meant an hour, not a contradiction. Telling them
       they typed it backwards would be wrong. Ask for the missing half. */
    if (!ap1 && !ap2 && end < start) {
      const h1 = Number(m[1]) % 12, h2 = Number(m[4]) % 12;
      const mm1 = m[2] || '00', mm2 = m[5] || '00';
      const say = (h, mm, ap) => (h === 0 ? 12 : h) + ':' + mm + ' ' + ap;
      return refuse('AMBIGUOUS', 'from',
        'Add AM or PM — “' + raw + '” could mean ' + say(h1, mm1, 'AM') + '–' + say(h2, mm2, 'AM') +
        ' or ' + say(h1, mm1, 'PM') + '–' + say(h2, mm2, 'PM') + '.', raw);
    }
    return judge(start, end, raw, opts);
  }
  m = AFTER_RE.exec(raw);
  if (m) {
    const start = toMinutes(m[1], m[2], m[3]);
    if (start === null) return refuse('NOT_A_TIME', 'from', 'Could not read “' + raw + '” as a time.', raw);
    return judge(start, null, raw, opts);
  }
  m = BEFORE_RE.exec(raw);
  if (m) {
    const end = toMinutes(m[1], m[2], m[3]);
    if (end === null) return refuse('NOT_A_TIME', 'to', 'Could not read “' + raw + '” as a time.', raw);
    return judge(null, end, raw, opts);
  }

  /* Anything else is the customer's own words. If the shared parser reads a
     promise out of them, that promise is held to the same rule; if it does
     not, the words are kept as words and never planned against. */
  const c = parseCommitment(raw);
  if (c && (c.kind === 'WINDOW' || c.kind === 'AFTER' || c.kind === 'BEFORE')) {
    const start = c.earliestMinutes === null ? null : c.earliestMinutes;
    const end = c.deadlineMinutes === null ? null : c.deadlineMinutes;
    const v = judge(start, end, raw, opts);
    /* A multi-interval or exclusion promise keeps its own wording — the
       canonical range text would lose the gap in the middle. */
    if (v.ok && Array.isArray(c.intervals) && c.intervals.length > 1) {
      return { ...v, kind: 'WORDS', canonical: raw, preview: windowPreview('WORDS', null, null, raw) };
    }
    return v;
  }
  return accept('WORDS', null, null, raw, estimatedServiceMinutes(opts));
}

/* THE SENTENCE AN API REFUSAL CARRIES. `null` when the window is fine. */
export function windowRefusal(text, opts = {}) {
  const v = validateDeliveryWindow(text, opts);
  return v.ok ? null : { code: v.code, field: v.field, says: v.says, text: v.text };
}

/* IS THIS STORED VALUE SOMETHING THE PLANNER MAY BUILD ON? A malformed window
   is never a constraint and never "no constraint" — it is a stop the day
   cannot plan until a person fixes the order. */
export function windowIsPlannable(text, opts = {}) {
  return validateDeliveryWindow(text, opts).ok;
}
