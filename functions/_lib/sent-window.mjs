/* THE WINDOW THE CUSTOMER WAS ACTUALLY TEXTED (FIELD RELIABILITY SPRINT 1).

   THE DEFECT. The message sheet lets the Operator edit the words before sending, and the owner's
   own day-before copy invites a customer to ask for a narrower time. But I SENT IT recorded the
   range the SERVER generated, carried back by the client, whatever the text on the screen now
   said. An Operator who widened "8:00 AM and 2:00 PM" to "7:00 AM and 3:00 PM" (or narrowed it for
   a customer who asked) left HSF believing a promise it never made, and day-of risk was then
   judged against the wrong window.

   WHY PARSING IS RIGHT HERE when 0058 said "never parse the prose". 0058 was about reading a
   promise back out of old messages LATER, where a copy edit silently changes history. This reads
   the final text ONCE, at the moment it is confirmed sent, and stores the result as structured
   facts. The prose is the only record of what the person actually typed; the generated range is
   only a record of what HSF suggested.

   WHEN IT CANNOT BE READ, NOBODY GUESSES. No time range, or two different ones, returns null, and
   the caller asks the Operator to say which window they gave. It never falls back to the
   generated one silently. */

/* "8:00 AM", "8 am", "8:00a.m.", "noon", "12 noon".

   WORD BOUNDARIES (FR1 review). Without them the reader found times inside other words and
   numbers: "noon" inside "afternoon", and the "12" of "Unit 12 - 8 AM to 2 PM" as the start of a
   12 AM to 8 AM window. So noon/midday must be whole words, a number may not be followed by
   another digit or a colon, and (checked in code, because Safari before 16.4 has no lookbehind
   and a regex syntax error would blank the Operator app) may not follow a letter, digit, colon,
   dot, slash, "$" or "#". */
const TIME = '(12\\s*noon\\b|\\bnoon\\b|\\bmidday\\b|\\d{1,2}(?::\\d{2})?(?![\\d:])(?:\\s*[ap]\\.?\\s*m\\b\\.?)?)';
const RANGE = new RegExp(
  '(\\b(?:between|from)\\s+)?' + TIME + '\\s*(?:\\band\\b|\\bto\\b|\\buntil\\b|\\btill\\b|-|\\u2013|\\u2014)\\s*' + TIME, 'gi');
const NOT_BEFORE_A_TIME = /[A-Za-z0-9:.\/$#]/;
/* THE CUSTOMER'S OWN TIMES ARE NOT A PROMISE (owner C2, 2026-10-09). "We know you have an appointment from
   10:00 AM to 11:00 AM, so we will make sure to get there after it, between 11:00 AM and 12:00 PM" holds two
   ranges that both read as "from ... to"/"between ... and"; the first is when the customer is busy. A range
   that directly follows "you have an appointment" / "you have something" is skipped. */
const THEIR_OWN_TIME = /\byou have (?:an appointment|something)\s*$/i;

function readTime(raw) {
  const t = String(raw || '').toLowerCase().replace(/\s+/g, '');
  if (/^(noon|midday|12noon)$/.test(t)) return { min: 720, meridiem: 'pm', explicit: true };
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?([ap])?\.?(?:m\.?)?$/);
  if (!m) return null;
  const h = Number(m[1]), mm = m[2] ? Number(m[2]) : 0;
  if (h < 1 || h > 12 || mm > 59) return null;
  if (!m[3]) return { hour: h, mm, meridiem: null, explicit: false };
  const pm = m[3] === 'p';
  return { min: ((h % 12) + (pm ? 12 : 0)) * 60 + mm, meridiem: pm ? 'pm' : 'am', explicit: true };
}

const at = (t, meridiem) => ((t.hour % 12) + (meridiem === 'pm' ? 12 : 0)) * 60 + t.mm;

/* One range, in minutes from local midnight, or null. A bare pair with no AM/PM anywhere
   ("between 2 and 5") is not read: it could be a count of anything. */
function readRange(a, b) {
  let s = readTime(a), e = readTime(b);
  if (!s || !e) return null;
  if (!s.explicit && !e.explicit) return null;
  const startMarked = s.explicit;
  /* "between 8 and 2 PM": the missing half takes the other's meridiem, unless that would put the
     start after the end, in which case it is the morning. */
  if (!s.explicit) {
    const same = at(s, e.meridiem);
    s = { min: same < e.min ? same : at(s, 'am') };
  }
  /* An unmarked start never means midnight: "Unit 12 - 8 AM" is an address, not a 12 AM window.
     A window that really starts then says "12 AM". */
  if (!startMarked && s.min < 60) return null;
  if (!e.explicit) {
    const same = at(e, s.meridiem);
    e = { min: same > s.min ? same : at(e, 'pm') };
  }
  if (!(e.min > s.min)) return null;
  return { start: s.min, end: e.min, startMarked };
}

/* Every candidate range, overlapping ones included, with where its two times sit. The search
   restarts one character after each match, so "12 - 8 AM to 2 PM" yields both "12 - 8 AM" and
   "8 AM to 2 PM" and the next step can choose. */
function candidates(body) {
  const out = [];
  const re = new RegExp(RANGE.source, 'gi');
  let m;
  while ((m = re.exec(body)) !== null) {
    const firstAt = m.index + (m[1] ? m[1].length : 0);
    const secondAt = m.index + m[0].length - m[3].length;
    re.lastIndex = m.index + 1;
    if (firstAt > 0 && NOT_BEFORE_A_TIME.test(body.charAt(firstAt - 1))) continue;
    if (THEIR_OWN_TIME.test(body.slice(0, m.index))) continue;
    const r = readRange(m[2], m[3]);
    if (!r) continue;
    const dup = out.find((c) => c.firstAt === firstAt);
    if (dup) { dup.introduced = dup.introduced || !!m[1]; continue; }
    out.push({ start: r.start, end: r.end, startMarked: r.startMarked, introduced: !!m[1], firstAt, secondAt });
  }
  return out;
}

/* THE ANSWER.
   { start, end }                 exactly one window is stated (repeats of it are fine)
   { ambiguous: true, windows }   two different windows: a person must say which
   null                           no window at all

   CHOOSING, in order:
     1. A range whose start has no AM/PM, whose end is the start of a fully marked range, is the
        tail of something else ("Apt 4 - 8 AM to 2 PM"): the fully marked range wins.
     2. One window, however many times it is repeated, is that window.
     3. Several: the ones introduced by "between" or "from" are the promise; if that leaves one,
        it is the answer.
     4. Otherwise two different windows: ambiguous, and Lyle says which. */
export function parseSentWindow(text) {
  const body = String(text || '');
  if (!body.trim()) return null;
  const all = candidates(body);
  const kept = all.filter((c) => c.startMarked ||
    !all.some((f) => f.startMarked && f.firstAt === c.secondAt));
  const distinct = (list) => {
    const d = [];
    for (const c of list) if (!d.some((f) => f.start === c.start && f.end === c.end)) d.push({ start: c.start, end: c.end });
    return d;
  };
  const found = distinct(kept);
  if (!found.length) return null;
  if (found.length === 1) return found[0];
  const introduced = distinct(kept.filter((c) => c.introduced));
  if (introduced.length === 1) return introduced[0];
  return { ambiguous: true, windows: found };
}

/* WHICH WINDOW TO STORE, and why — the one decision the send endpoint makes.

     SENT_TEXT            read from the words that were sent; always wins
     OPERATOR_CONFIRMED   the text states none (or two), and the Operator said which window
     null                 neither: the caller must ask, not store the generated range */
export function sentWindowToStore({ bodyText, confirmedStart, confirmedEnd, confirmed = false }) {
  const parsed = parseSentWindow(bodyText);
  if (parsed && !parsed.ambiguous) {
    return { start: parsed.start, end: parsed.end, source: 'SENT_TEXT' };
  }
  const s = Number(confirmedStart), e = Number(confirmedEnd);
  if (confirmed && confirmedStart !== null && confirmedStart !== undefined && confirmedStart !== '' &&
      confirmedEnd !== null && confirmedEnd !== undefined && confirmedEnd !== '' &&
      Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e <= 1440 && e > s) {
    return { start: Math.round(s), end: Math.round(e), source: 'OPERATOR_CONFIRMED' };
  }
  return { start: null, end: null, source: null,
    ambiguous: !!(parsed && parsed.ambiguous), windows: parsed && parsed.ambiguous ? parsed.windows : null };
}
