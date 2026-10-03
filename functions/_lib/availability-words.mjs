/* WHAT A DRIVER SAID, AS HOURS THE PLANNER CAN USE (DO1, 2026-09-22).
 *
 * Bray types the reply the way it came in: "all day", "7-12", "after 1", "until 3", "one delivery
 * around 7", "maybe after football", "not sure yet". This turns the common shapes into the fields
 * routing needs — a start, an end, whether the end is a hard limit — and keeps the words as the
 * note, always, because the words carry nuance no field does.
 *
 * WHAT IT REFUSES TO DO. It never invents hours. "All day" gives no times at all (the planner's
 * own day bounds apply and the screen says the hours were not given); "maybe after football" gives
 * nothing but the note and a soft UNSURE. A reply it cannot read is returned as words only, never
 * as a guess. This is a handful of patterns, not a language model.
 *
 * Times follow how people talk about a delivery day: a bare 1–6 is afternoon (1 PM – 6 PM), a bare
 * 7–11 is morning unless it is the END of a range that started later ("after 12 until 7" → 7 PM),
 * 12 is noon. "am"/"pm" always wins.
 */
const WORD_NUMS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, noon: 12 };

let lastAmbiguous = false;
function clock(tok, { after = null, single = false, evening = false } = {}) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(String(tok || '').trim().toLowerCase());
  let h, min = 0, ap = null;
  if (m) { h = Number(m[1]); min = Number(m[2] || 0); ap = m[3] ? m[3][0] : null; }
  else if (WORD_NUMS[String(tok || '').trim().toLowerCase()]) h = WORD_NUMS[String(tok).trim().toLowerCase()];
  else return null;
  if (h > 23 || min > 59) return null;
  if (ap === 'p' && h < 12) h += 12;
  else if (ap === 'a' && h === 12) h = 0;
  else if (!ap && h >= 1 && h <= 6) h += 12;                 // "after 1" is one in the afternoon
  else if (!ap && h >= 7 && h <= 11 && after !== null && h * 60 + min <= after) h += 12;  // "12-7" ends at 7 PM
  else if (!ap && h >= 7 && h <= 11 && single) {
    /* "around 7", "after 8": morning or evening? An evening word settles it; otherwise HSF does
       not guess — the screen asks AM or PM. */
    if (evening) h += 12; else lastAmbiguous = true;
  }
  return h * 60 + min;
}
const hhmm = (mins) => String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');

/* → { level: 'AVAILABLE'|'UNSURE'|'UNAVAILABLE'|null, start: 'HH:MM'|null, end: 'HH:MM'|null,
       end_is_hard: bool, whole_day: bool, one_delivery: bool, understood: bool, note } */
export function readAvailability(said) {
  const note = String(said || '').trim();
  const t = note.toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const out = { level: null, start: null, end: null, end_is_hard: false, whole_day: false,
    one_delivery: false, needs_am_pm: false, understood: false, note: note || null };
  lastAmbiguous = false;
  if (!t) return out;

  if (/\b(can'?t|cannot|no\b|not available|busy|out of town)/.test(t) && !/\bnot sure\b/.test(t)) {
    return { ...out, level: 'UNAVAILABLE', understood: true };
  }
  const unsure = /\b(maybe|not sure|might|possibly|probably|depends|tbd|let you know)\b/.test(t);
  out.one_delivery = /\bone (delivery|stop|load)\b|\bjust one\b/.test(t);
  const evening = /\b(tonight|evening|night|after work|after practice|after school|after football|pm)\b/.test(t);

  if (/\ball day\b|\bwhole day\b|\bfor the day\b|\bany ?time\b|\bwhenever\b/.test(t)) {
    out.whole_day = true;
  }
  const T = '(\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|a|p)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon)';
  let m;
  if ((m = new RegExp('\\b' + T + '\\s*(?:-|to|till|til|until)\\s*' + T + '\\b').exec(t))) {
    const s = clock(m[1]);
    const e = clock(m[2], { after: s });
    if (s !== null && e !== null && e > s) { out.start = hhmm(s); out.end = hhmm(e); }
  } else {
    if ((m = new RegExp('\\b(?:after|from|starting|start at|at)\\s+' + T + '\\b').exec(t))) {
      const s = clock(m[1], { single: true, evening }); if (s !== null) out.start = hhmm(s);
    }
    if ((m = new RegExp('\\b(?:until|till|til|by|before|done by|have to be done by|need to leave by)\\s+' + T + '\\b').exec(t))) {
      const e = clock(m[1], { after: out.start ? clock(out.start) : null }); if (e !== null) out.end = hhmm(e);
    }
    if (!out.start && !out.end && (m = new RegExp('\\baround\\s+' + T + '\\b').exec(t))) {
      /* "one delivery around 7": a point in time, not a shift. Recorded as a narrow window either
         side of it, so the planner can only ever place something there — never a whole day. */
      const c = clock(m[1], { single: true, evening });
      if (c !== null) { out.start = hhmm(Math.max(0, c - 30)); out.end = hhmm(Math.min(23 * 60 + 59, c + 30)); }
    }
  }
  /* AN END THE DRIVER STATES IS HIS LIMIT, whatever the phrasing ("7-12", "until 3", "done by 3"):
     the planner may not route him past it. An end HSF assumed is never hard — there is none here. */
  out.end_is_hard = !!out.end;
  out.needs_am_pm = lastAmbiguous;

  out.understood = (out.whole_day || !!out.start || !!out.end) && !out.needs_am_pm;
  out.level = unsure ? 'UNSURE' : (out.understood ? 'AVAILABLE' : 'UNSURE');
  return out;
}

/* How a stored window reads back to a person. */
export function windowWords({ start, end, end_is_hard: hard, whole_day: all } = {}) {
  const w = (s) => { if (!s) return ''; const [h, m] = String(s).split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM'; const hh = h % 12 === 0 ? 12 : h % 12; return hh + ':' + String(m).padStart(2, '0') + ' ' + ap; };
  if (start && end) return w(start) + ' to ' + w(end) + (hard ? ' (has to be done by then)' : '');
  if (start) return 'from ' + w(start);
  if (end) return 'until ' + w(end) + (hard ? ' (hard stop)' : '');
  return all ? 'all day (no hours given)' : 'hours not given';
}
