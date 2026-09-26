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

/* "8:00 AM", "8 am", "8:00a.m.", "noon", "12 noon". */
const TIME = '(noon|midday|12\\s*noon|\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?\\s*m\\.?)?)';
const RANGE = new RegExp(
  '(?:between|from)?\\s*' + TIME + '\\s*(?:and|to|until|till|-|\\u2013|\\u2014)\\s*' + TIME, 'gi');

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
  /* "between 8 and 2 PM": the missing half takes the other's meridiem, unless that would put the
     start after the end, in which case it is the morning. */
  if (!s.explicit) {
    const same = at(s, e.meridiem);
    s = { min: same < e.min ? same : at(s, 'am') };
  }
  if (!e.explicit) {
    const same = at(e, s.meridiem);
    e = { min: same > s.min ? same : at(e, 'pm') };
  }
  if (!(e.min > s.min)) return null;
  return { start: s.min, end: e.min };
}

/* THE ANSWER.
   { start, end }                 exactly one window is stated (repeats of it are fine)
   { ambiguous: true, windows }   two different windows: a person must say which
   null                           no window at all */
export function parseSentWindow(text) {
  const body = String(text || '');
  if (!body.trim()) return null;
  const found = [];
  RANGE.lastIndex = 0;
  let m;
  while ((m = RANGE.exec(body)) !== null) {
    const r = readRange(m[1], m[2]);
    if (r && !found.some((f) => f.start === r.start && f.end === r.end)) found.push(r);
  }
  if (!found.length) return null;
  if (found.length > 1) return { ambiguous: true, windows: found };
  return found[0];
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
