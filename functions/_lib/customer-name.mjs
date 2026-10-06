/* HOW HSF ADDRESSES A CUSTOMER (NAME TRUTH, owner rule 2026-10-06; customer-messaging-1).

   THE RULE, IN FULL.
     - A customer HSF knows is a Mr. or a Ms., and whose surname HSF knows: "Mr. Smith", "Ms. O'Brannigan".
     - A known Mr./Ms. with only a first name: "Mr. Dave", "Ms. Nancy" (owner 2026-10-05, 10-06).
     - No known title: the first name alone ("Nancy"). Never a guessed title.
     - No first name, a surname, and no known title: CUSTOMER NAME REQUIRED. "Mr. Smith" would be a guess.
     - Nothing usable at all: CUSTOMER NAME REQUIRED, and the draft is blocked.
     - Never a title nobody chose: "Mr. Nancy" only if somebody recorded Mr. for Nancy.
     - Names are capitalized properly at render (properCase); stored data is never rewritten.

   NEVER INFER A TITLE. Not from the first name, not from a guess at gender, not from the surname, not
   from AI, and not from a historical default. The old rule put "Mr." in front of every surname with
   no recorded title; on the 2026-10-06 measurement 13 of 14 drafts due opened with a "Mr." nobody had
   chosen, while 1 of 35 season orders had a recorded title. DEFAULT_TITLE is kept as an export for
   old importers and is null: it can never produce a title.

   THE TITLES A PERSON CAN RECORD are Mr. and Ms. (the order sheet's picker: Mr. / Ms. / Not known).
   A legacy recorded "Mrs." or "Miss" is a Ms. somebody chose, so it reads Ms. A "Dr." or anything else
   is not a Mr./Ms. title and counts as NO KNOWN TITLE. A title typed into the name ("Mr. Lyle Webb")
   is a title somebody chose, exactly like the picker.

   PLACEHOLDER SURNAMES ARE NO SURNAME. "Unknown", "N/A", "NA", "TBD", "none", "-" and a blank are
   what a form gets when somebody did not know: "Nancy Unknown" is Nancy, never "Ms. Unknown".

   ONE HELPER, EVERY DRAFT. Day-before, its update, running late, follow-up, review ask, reorder,
   distance fee, service recovery and acknowledgment all ask `customerSalutation` (or the order form
   `salutationForOrder`). tests/backend/customer-name.test.mjs holds the table.

   THE DRIVER APP IS NOT CHANGED BY THIS PASS. sop-data.js keeps its own browser copy for driver-
   authored texts (a driver's own ETA text is the driver writing), and a Driver release is a
   separate decision (customer-messaging-1 leaves Driver 4.20.0 / v52 untouched). */

export const NAME_REQUIRED = 'NAME_REQUIRED';
/* What the Operator reads when a draft cannot be written. One string, so every screen says it the
   same way and a test can look for it. */
export const NAME_REQUIRED_WORDS = 'CUSTOMER NAME REQUIRED';
/* The old names, kept so every caller keeps compiling. They mean the new thing. */
export const LAST_NAME_NEEDED = NAME_REQUIRED;
export const LAST_NAME_NEEDED_WORDS = NAME_REQUIRED_WORDS;

/* NO DEFAULT TITLE (owner rule 2026-10-06). Null on purpose: `x || DEFAULT_TITLE` yields no title. */
export const DEFAULT_TITLE = null;

/* What the order sheet's picker offers, and the only values a stored title may take. */
export const TITLE_CHOICES = Object.freeze(['Mr.', 'Ms.']);

/* Recorded or typed honorifics, mapped to the Mr./Ms. set. A key mapping to null is a word that IS
   an honorific (so it is not read as a first name) but is not a Mr./Ms. title. */
const HONORIFICS = { mr: 'Mr.', mister: 'Mr.', ms: 'Ms.', mrs: 'Ms.', miss: 'Ms.', dr: null };

/* Generational and professional suffixes. They belong to the name but not to a greeting. */
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'md', 'phd', 'dds', 'dvm', 'cpa']);

/* A HOUSEHOLD NAME IS A SURNAME. "The Smith Family", "Smith Household", "Smith Residence". */
const HOUSEHOLD = new Set(['family', 'household', 'residence']);

/* Surname particles. "Nico Du Pienaar" has the surname Du Pienaar. Only read AFTER the first word. */
const PARTICLES = new Set(['van', 'von', 'de', 'del', 'della', 'der', 'den', 'du', 'da', 'di',
  'dos', 'das', 'la', 'le', 'st', 'ste', 'saint', 'bin', 'ibn', 'al', 'el', 'ter', 'ten', 'vander']);

/* What a form says when nobody knew the surname. */
const PLACEHOLDERS = new Set(['unknown', 'unk', 'n/a', 'na', 'tbd', 'none', 'null', '-', '--', '?', '??', 'x']);

const bare = (w) => String(w || '').toLowerCase().replace(/[.,]/g, '');
const isHonorific = (w) => Object.prototype.hasOwnProperty.call(HONORIFICS, bare(w));
export const isPlaceholderName = (w) => {
  const b = String(w || '').trim().toLowerCase().replace(/[.,]/g, '');
  return !b || PLACEHOLDERS.has(b);
};

/* A stored or typed title, as Mr. / Ms. / null. Never a guess: null is "not known". */
export function normalizeTitle(title) {
  const b = bare(title).trim();
  return Object.prototype.hasOwnProperty.call(HONORIFICS, b) ? HONORIFICS[b] : null;
}

/* CAPITALIZED PROPERLY, AT RENDER (owner request 2026-10-06). A name PART (the first name, or the
   surname with its particles) typed all lower-case or ALL CAPS is title-cased per word, after hyphens
   and apostrophes too: dave -> Dave, smith-jones -> Smith-Jones, o'brannigan -> O'Brannigan,
   DU PIENAAR -> Du Pienaar. A part typed in deliberate mixed case is a person's own spelling and is
   kept exactly: McDonald, DeAngelo, MacLeod, van der Benning. Known limitation: no "Mc"/"Mac" rule is
   invented for one-case input, so "mcdonald" reads "Mcdonald". Stored data is never rewritten. */
function titleCase(word) {
  return String(word).toLowerCase().replace(/(^|[\s\-'’])([a-zà-ɏ])/g, (m, p, c) => p + c.toUpperCase());
}
export function properCase(part) {
  if (part === null || part === undefined || part === '') return part;
  const s = String(part);
  const letters = s.replace(/[^A-Za-zÀ-ɏ]/g, '');
  return letters === letters.toLowerCase() || letters === letters.toUpperCase() ? titleCase(s) : s;
}
const hasLetters = (w) => /[A-Za-zÀ-ɏ]/.test(String(w || ''));
/* An initial ("S.", "J") is not a name. */
const isInitial = (w) => /^[A-Za-zÀ-ɏ]\.?$/.test(String(w || '').trim());
const validFirst = (w) => {
  const s = String(w || '').replace(/\./g, '');
  return /^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’\-]+$/.test(s) ? s : null;
};

/* THE CANONICAL PARTS of a name: { first_name, last_name, title }.
   `title` is the RECORDED title (the order's field) and wins over one typed into the name. A title
   is only ever Mr., Ms. or null. Nothing here guesses: a part HSF cannot stand behind is null. */
export function customerNameParts(fullName, { title = null } = {}) {
  const recordedField = normalizeTitle(title);
  let typed = null;
  const out = (first, last) => ({ first_name: properCase(first) || null, last_name: properCase(last) || null,
    title: recordedField || typed || null });

  let s = String(fullName || '')
    .replace(/\([^)]*\)/g, ' ')                               /* "Robert (Bob) Smith" */
    .replace(/"[^"]*"|“[^”]*”/g, ' ')            /* 'Robert "Bob" Smith' */
    .replace(/[ \s]+/g, ' ').trim();
  if (!s) return out(null, null);

  /* "Smith, Lyle" and "Lyle Smith, Jr.": a comma either ends the name with a suffix or puts the
     surname first. */
  if (s.indexOf(',') !== -1) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    while (parts.length > 1 && parts[parts.length - 1].split(' ').every((w) => SUFFIXES.has(bare(w)))) parts.pop();
    if (parts.length >= 2) {
      let sur = parts[0].split(' ').filter(Boolean);
      while (sur.length > 1 && isHonorific(sur[0])) { typed = typed || normalizeTitle(sur[0]); sur.shift(); }
      sur = sur.filter((w) => !isPlaceholderName(w));
      const firstWords = parts[1].split(' ').filter((w) => w && !isHonorific(w));
      const last = sur.length && !isInitial(sur.join('')) && hasLetters(sur.join('')) ? sur.join(' ') : null;
      return out(validFirst(firstWords[0]), last);
    }
    s = parts[0] || '';
  }

  let words = s.split(' ').filter(Boolean);
  /* SURNAME-ONLY SHAPES. A typed honorific ("Mr. Smith", "Dr. Lee") or a household word ("The Smith
     Family") says the one word after it is the surname. */
  let surnameOnly = false;
  while (words.length && isHonorific(words[0])) {
    typed = typed || normalizeTitle(words[0]);
    words.shift();
    surnameOnly = true;
  }
  let hadThe = false;
  if (words.length > 1 && bare(words[0]) === 'the') { words.shift(); hadThe = true; }
  /* Suffixes, household words, placeholders and tokens with no letters ("Mark Webb 2") are not
     part of the surname. */
  let household = false;
  while (words.length) {
    const w = words[words.length - 1];
    if (HOUSEHOLD.has(bare(w)) && words.length > 1) { words.pop(); household = true; continue; }
    if (SUFFIXES.has(bare(w)) || !hasLetters(w) || isPlaceholderName(w)) { words.pop(); continue; }
    break;
  }
  if (!words.length) return out(null, null);

  if (words.length === 1) {
    const w = words[0];
    /* After a typed title or with a household word the one word IS the surname. */
    if (surnameOnly || household) {
      return out(null, isInitial(w) || !hasLetters(w) ? null : w);
    }
    /* "The Smiths", "Family": a household with nothing HSF can use. */
    if (hadThe || HOUSEHOLD.has(bare(w))) return out(null, null);
    return out(validFirst(w), null);
  }

  /* Two or more words: the surname is the last word with its particles; the first word is the
     first name ("Nico Du Pienaar" -> Nico + Du Pienaar). After a typed title the first word may
     itself be a particle ("Mr. Du Pienaar"). */
  let start = words.length - 1;
  const floor = surnameOnly && !household ? 0 : 1;
  while (start - 1 >= floor && PARTICLES.has(bare(words[start - 1]))) start--;
  const lastWords = words.slice(start);
  const lastCore = lastWords.join('').replace(/\./g, '');
  const last = !hasLetters(lastCore) || isInitial(lastCore) ? null : lastWords.join(' ');
  const first = start > 0 ? validFirst(words[0]) : null;
  return out(first, last);
}

/* THE GREETING, decided once.
   { ok: true,  salutation: 'Mr. Smith', kind: 'TITLE_SURNAME', title: 'Mr.', lastName, firstName }
   { ok: true,  salutation: 'Nancy',     kind: 'FIRST_NAME', firstNameOnly: true, title: null, ... }
   { ok: false, salutation: null, reason: 'NAME_REQUIRED', words: 'CUSTOMER NAME REQUIRED' } */
export function greetingFromParts(parts) {
  const p = parts || {};
  const t = TITLE_CHOICES.includes(p.title) ? p.title : null;
  const base = { first_name: p.first_name || null, last_name: p.last_name || null, title_known: t };
  if (t && p.last_name) {
    return { ok: true, salutation: t + ' ' + p.last_name, kind: 'TITLE_SURNAME', title: t,
      lastName: p.last_name, firstName: p.first_name || null, firstNameOnly: false, reason: null, words: null, ...base };
  }
  /* A KNOWN title with only a first name (owner 2026-10-05, confirmed 2026-10-06): "Mr. Dave",
     "Ms. Nancy". The title is one somebody recorded or typed; it is never inferred. */
  if (t && p.first_name) {
    return { ok: true, salutation: t + ' ' + p.first_name, kind: 'TITLE_FIRST_NAME', title: t,
      lastName: null, firstName: p.first_name, firstNameOnly: true, reason: null, words: null, ...base };
  }
  if (p.first_name) {
    return { ok: true, salutation: p.first_name, kind: 'FIRST_NAME', title: null,
      lastName: p.last_name || null, firstName: p.first_name, firstNameOnly: true, reason: null, words: null, ...base };
  }
  return { ok: false, salutation: null, kind: null, title: null, lastName: p.last_name || null, firstName: null,
    firstNameOnly: false, reason: NAME_REQUIRED, words: NAME_REQUIRED_WORDS,
    /* Why, in words a person can act on. */
    why: p.last_name ? 'Only a surname is known and no Mr. or Ms. is recorded.' : 'No usable name is recorded.',
    ...base };
}

/* THE ANSWER for a name and a recorded title. Every template asks this. */
export function customerSalutation(fullName, { title = null } = {}) {
  return greetingFromParts(customerNameParts(fullName, { title }));
}

/* Convenience for the common case: the salutation string, or null when the name is required. */
export function salutationOrNull(fullName, opts) {
  const a = customerSalutation(fullName, opts);
  return a.ok ? a.salutation : null;
}

/* THE ORDER'S OWN WAY OF ASKING. Most callers hold an order row. */
export function salutationForOrder(order) {
  return customerSalutation(order && order.customer_name, { title: order && order.title });
}

/* The name truth an Operator screen shows beside the title picker. */
export function nameTruth(order) {
  const parts = customerNameParts(order && order.customer_name, { title: order && order.title });
  const g = greetingFromParts(parts);
  return { first_name: parts.first_name, last_name: parts.last_name, title: parts.title,
    greeting: g.ok ? g.salutation : null, greeting_kind: g.kind,
    blocked: !g.ok, blocked_words: g.ok ? null : NAME_REQUIRED_WORDS, why: g.ok ? null : g.why };
}

/* A stored title: 'Mr.', 'Ms.' or null (NOT KNOWN). Anything else is refused by the caller. */
export function storableTitle(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  const s = String(value).trim();
  if (!s || /^(not known|unknown|none|null)$/i.test(s)) return { ok: true, value: null };
  const t = normalizeTitle(s);
  return TITLE_CHOICES.includes(t) && /^(mr|ms)\.?$/i.test(s) ? { ok: true, value: t } : { ok: false, value: null };
}

/* NO EM DASH IN A CUSTOMER DRAFT (owner rule). */
export const EM_DASH = /—/;
export function withoutEmDash(text) {
  return text === null || text === undefined ? text : String(text).replace(/\s*—\s*/g, ', ');
}
