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
       not guess — the screen asks AM or PM. ELEVEN IS THE EXCEPTION: "after 11" is the morning,
       because a start at 11 PM is past the barn's 7 PM rule and nobody means it. */
    if (evening) h += 12; else if (h !== 11) lastAmbiguous = true;
  }
  return h * 60 + min;
}
const hhmm = (mins) => String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');

/* THE WORDS THAT MEAN "NO, THAT IS NOT A NO" (availability-truth-1, 2026-10-08).
   "yes, no problem" and "no worries" contain the word no and answer the opposite question. They are
   removed before anything else is read, so the bare word can never match inside them. */
const NOT_A_NO = /\b(no problem|no problems|no prob|no worries|no worry|no issue|no issues|not a problem|no big deal)\b/g;

/* A HEDGE IS A MAYBE, EVEN WITH A TIME ON IT. "probably after 11" is not a promise to be there at 11. */
const HEDGE = new RegExp('\\b(' + [
  'maybe', 'not sure', 'unsure', 'not certain', 'might', 'possibly', 'probably', 'depends', 'depending', 'tbd',
  'let you know', 'should be able to', 'i think so', 'i think', 'hopefully', 'if i can', 'we.?ll see',
  'i.?ll try', 'will try', 'can.?t promise', 'cannot promise', 'idk', 'i don.?t know', 'not positive', 'perhaps'
].join('|') + ')\\b');

/* A CLEAR NO. "no" counts only as the answer itself (the first word, or all there is); a "no" in the
   middle of a sentence ("I have no idea") is not a refusal. */
const NEGATIVE_LEAD = /^(no|nope|nah|naw)\b/;
const NEGATIVE_ANY = /\b(can.?t|cannot|can not|cant|not available|unavailable|not able|unable|busy|out of town|out of state|won.?t be able|not going to be able|can.?t make it)\b/;

/* THE EXACT BARE YESES. Anything with a qualifier left over is not one of these. */
const BARE_YES = new Set(['yes', 'yep', 'yeah', 'ya', 'yea', 'yup', 'sure', 'ok', 'okay', 'k', 'yes sir', 'yessir',
  'i can drive', 'i can', 'yes i can', 'yes i can drive', 'i can do it', 'yes i can do it', 'im in', 'i am in', 'yes im in',
  'count me in', 'all day', 'yes all day', 'sure thing', 'absolutely', 'definitely', 'for sure', 'of course', 'yes please']);

/* Words that carry no information about whether or when: dropped before the exact test. */
const FILLER = /\b(please|thanks|thank you|thx|ty|sir|maam|ma am|bro|dude|man|lol|haha|hey|hi|hello|ok so|so|well|then|this|on|for|the|saturday|sat|sunday|friday|tomorrow|today|weekend|week)\b/g;

const plain = (text) => String(text || '').toLowerCase()
  .replace(/[‘’`]/g, "'").replace(/[–—]/g, '-')
  .replace(/[!?.,;]+/g, ' ').replace(/\s+/g, ' ').trim();

/* → { level: 'AVAILABLE'|'UNSURE'|'UNAVAILABLE'|null,
       state: 'CAN_DRIVE'|'CANNOT_DRIVE'|'MAYBE'|null   (the canonical contract, availability-state.mjs),
       start: 'HH:MM'|null, end: 'HH:MM'|null, end_is_hard: bool, whole_day: bool, one_delivery: bool,
       hedged: bool, understood: bool, needs_am_pm: bool, note }

   THE RULE (no interpreter, a handful of patterns):
     a clear no                                              → CANNOT_DRIVE
     a hedge, with or without a time                         → MAYBE, the words kept as the note
     an exact bare yes ("yes", "ok", "i'm in", "all day"…)   → CAN_DRIVE, all day, no hours invented
     a stated time ("7-1", "until noon", "after 11")         → CAN_DRIVE with that window, end hard
     anything else, or a time that could be AM or PM         → MAYBE, not understood (the screen asks)
   A bare "yes" used to read as UNSURE here (no time, so "not understood"), and the planner never counts
   an unsure driver: the owner's Saturday looked short of drivers when they had said yes. */
export function readAvailability(said) {
  const note = String(said || '').trim();
  const out = { level: null, state: null, start: null, end: null, end_is_hard: false, whole_day: false,
    one_delivery: false, hedged: false, needs_am_pm: false, understood: false, note: note || null };
  lastAmbiguous = false;
  const p0 = plain(note);
  if (!p0) return out;
  const t = p0.replace(NOT_A_NO, ' ').replace(/\s+/g, ' ').trim();     // "yes no problem" → "yes"

  const hedged = HEDGE.test(t);
  out.hedged = hedged;
  out.one_delivery = /\bone (delivery|stop|load)\b|\bjust one\b/.test(t);
  const evening = /\b(tonight|evening|night|after work|after practice|after school|after football|pm)\b/.test(t);

  /* ---- the times, read first because a no and a yes both need to know whether there is one ---- */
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
    if ((m = new RegExp('\\b(?:until|till|til|by|before|done by|have to be done by|need to leave by|leave by|gotta leave by)\\s+' + T + '\\b').exec(t))) {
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
  const hasTime = !!(out.start || out.end);
  const allDay = /\ball day\b|\bwhole day\b|\bfor the day\b|\bany ?time\b|\bwhenever\b/.test(t);

  /* ---- a hedge is a maybe, whatever else is said ---- */
  if (hedged) {
    out.whole_day = false;
    out.state = 'MAYBE'; out.level = 'UNSURE'; out.understood = true;
    return out;
  }

  /* ---- a clear no. Mixed with a yes or a time ("can't before 11"), it is a limit, not a no: ask. ---- */
  const core = t.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  const negative = NEGATIVE_LEAD.test(t) || NEGATIVE_ANY.test(t);
  const yesLead = /^(yes|yep|yeah|ya|yea|yup|sure|ok|okay)\b/.test(t);
  if (negative) {
    if (hasTime || (yesLead && !NEGATIVE_LEAD.test(t))) {
      out.state = 'MAYBE'; out.level = 'UNSURE'; out.understood = false;    // "yes but can't after 3": say which
      return out;
    }
    out.start = null; out.end = null; out.end_is_hard = false;
    out.state = 'CANNOT_DRIVE'; out.level = 'UNAVAILABLE'; out.understood = true;
    return out;
  }

  /* ---- a stated window ---- */
  if (hasTime) {
    out.whole_day = false;
    if (out.needs_am_pm) { out.state = 'MAYBE'; out.level = 'UNSURE'; out.understood = false; return out; }
    out.state = 'CAN_DRIVE'; out.level = 'AVAILABLE'; out.understood = true;
    return out;
  }

  /* ---- a bare yes, and only a bare yes, is the whole day ---- */
  const bare = core.replace(/'/g, '');
  if (BARE_YES.has(bare) || BARE_YES.has(core) || (allDay && (core === 'all day' || /^(yes |yeah |yep |i can |sure )?(all day|whole day|for the day|anytime|any time|whenever)$/.test(core)))) {
    out.whole_day = true;
    out.state = 'CAN_DRIVE'; out.level = 'AVAILABLE'; out.understood = true;
    return out;
  }

  /* ---- anything else is not guessed at ---- */
  out.state = 'MAYBE'; out.level = 'UNSURE'; out.understood = false;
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
