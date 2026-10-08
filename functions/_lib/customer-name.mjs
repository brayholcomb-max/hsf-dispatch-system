/* HOW HSF ADDRESSES A CUSTOMER (owner rule, current as of 2026-10-08; supersedes the 2026-09-25
   "Mr. + last name" default).

   THE RULE. HSF NEVER GUESSES Mr. OR Ms. A title is used only when HSF actually has one:
     - recorded on the order (`title`), or typed into the name ("Mrs. Smith", "Dr. Lee"). It is
       used with the LAST name: "Mrs. Smith". A recorded title outranks a typed one.
     - NO recorded title: the FIRST name, capitalised properly. "martha rimm" and "Martha Rimm" are
       "Martha"; "DAVE SMITH" is "Dave". A name typed in one case is title-cased; mixed case is the
       person's own spelling and is kept ("DeShawn"). Only an all-caps first name that looks like
       initials (exactly two letters: "JP", "TJ") is kept as typed; "BOB" is "Bob".
       The same holds word by word for a surname ("dave smith" and "Dave smith" are both
       "Smith"; "McDonald" is kept) and after a hyphen or apostrophe ("mary-kate" is
       "Mary-Kate", "o'neil" is "O'Neil").
     - a first name only (or an initial-led name like "Lyle S.") WITH a recorded title keeps the
       earlier owner rule: "Mr. Cassius", "Miss Nancy".
     - the production defect this replaces: a customer named Martha went out as "Mr. Rimm" because
       DEFAULT_TITLE was 'Mr.'. It is now null: `x || DEFAULT_TITLE` yields no title.

   NEVER INVENT A NAME. A blank name, a lone initial ("J."), a household with no first name and no
   title ("The Smith Family"), or a title with only an initial ("Mr. S.") has nothing HSF can
   honestly say. The answer is then an explicit LAST_NAME_NEEDED result (the constant names are
   unchanged so callers do not break) and callers say CUSTOMER LAST NAME NEEDED to the Operator
   instead of drafting copy. Seven templates once each implemented their own first-word split;
   the decision lives here, once, and every template asks it.

   `lastName` is still reported when the name has one, even when the greeting is the first name
   alone, because internal labels (where-trucks) use it. `firstNameOnly` is true whenever the
   greeting does not contain the surname.

   A BROWSER COPY LIVES IN sop-data.js (HSF.customerSalutation), because the Driver app is a
   classic script and cannot import this module. tests/backend/customer-name.test.mjs runs the
   same table of names through both. The Driver copy still has the OLD default until the
   driver-release-train ships; the test skips parity for the no-title rows only until then. */

export const LAST_NAME_NEEDED = 'LAST_NAME_NEEDED';
/* What the Operator reads when a draft cannot be written. One string, so every screen says it
   the same way and a test can look for it. */
export const LAST_NAME_NEEDED_WORDS = 'CUSTOMER LAST NAME NEEDED';

/* NO DEFAULT TITLE. Null on purpose: HSF never guesses Mr. or Ms. */
export const DEFAULT_TITLE = null;

/* The honorifics a person can record. Anything else in the title field is ignored, not echoed
   into a customer's text. */
const TITLES = { mr: 'Mr.', mrs: 'Mrs.', ms: 'Ms.', miss: 'Miss', dr: 'Dr.' };

/* Generational and professional suffixes. They belong to the name but not to a greeting:
   "Lyle Smith Jr." is "Mr. Smith". */
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'md', 'phd', 'dds', 'dvm', 'cpa']);

/* A HOUSEHOLD NAME IS A SURNAME. "The Smith Family", "Smith Household", "Smith Residence" are how
   people fill an order form for a house. The trailing word is dropped like a suffix and a leading
   "The" with it; what remains is the surname, so the owner rule still applies: "Mr. Smith". */
const HOUSEHOLD = new Set(['family', 'household', 'residence']);

/* Surname particles. "Nico Du Pienaar" is Mr. Du Pienaar, not Mr. Pienaar. Only ever read AFTER
   the first word, so a first name that happens to be "Van" or "Al" is still a first name. */
const PARTICLES = new Set(['van', 'von', 'de', 'del', 'della', 'der', 'den', 'du', 'da', 'di',
  'dos', 'das', 'la', 'le', 'st', 'ste', 'saint', 'bin', 'ibn', 'al', 'el', 'ter', 'ten', 'vander']);

const bare = (w) => String(w || '').toLowerCase().replace(/[.,]/g, '');

export function normalizeTitle(title) {
  return TITLES[bare(title)] || null;
}

/* "o'NEIL" → "O'Neil", "garcia-lopez" → "Garcia-Lopez". Only applied when the whole name was typed
   in one case, because mixed case is a person's own spelling ("McDonald", "de la Cruz"). */
function titleCase(word) {
  return String(word).toLowerCase().replace(/(^|[\s\-'\u2019])([a-z])/g, (m, p, c) => p + c.toUpperCase());
}

/* ONE WORD, PROPERLY CAPITALISED. A word typed in one case ("dave", "DAVE", "o'neil") is title-cased;
   a word in mixed case is the person's own spelling and is kept ("McDonald", "DeShawn"), except that
   a lower-case letter straight after a hyphen or apostrophe in a word that starts with a capital is
   lifted ("Mary-kate" is "Mary-Kate", "O'neil" is "O'Neil"). A lower-case surname particle
   ("de", "van") keeps its case when the rest of the surname is mixed ("de la Cruz"). */
function properWord(word) {
  const w = String(word);
  if (!/[A-Za-zÀ-ɏ]/.test(w)) return w;
  if (w === w.toLowerCase() || w === w.toUpperCase()) return titleCase(w);
  if (/^[A-ZÀ-Þ]/.test(w)) return w.replace(/([\-'\u2019])([a-zà-ÿ])/g, (m, p, c) => p + c.toUpperCase());
  return w;
}
/* A first name: "Martha" from "martha", "MARTHA", "Martha"; mixed case kept. An ALL-CAPS name of exactly
   two letters ("JP", "TJ") looks like initials and is kept as typed; "BOB" is "Bob". */
function firstNameCase(word) {
  const w = String(word);
  const letters = w.replace(/[^A-Za-zÀ-ɏ]/g, '');
  if (letters.length === 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return w;
  return properWord(w);
}
/* A surname, word by word. A lower-case particle stays lower-case when a later word carries the name. */
function lastNameCase(words) {
  const list = Array.isArray(words) ? words : String(words).split(' ');
  return list.map((w, i) => (i < list.length - 1 && PARTICLES.has(bare(w)) && w === w.toLowerCase()
    && list.slice(i + 1).some((x) => x !== x.toLowerCase())) ? w : properWord(w)).join(' ');
}
/* The first name of a full name, properly capitalised, for a LABEL or a draft that holds only the first
   word ("Check in with Dave"). Leading honorifics are skipped. Null for a blank name. */
export function properFirstName(fullName) {
  const words = String(fullName || '').replace(/[ \s]+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length > 1 && normalizeTitle(words[0])) words.shift();
  return words.length && !normalizeTitle(words[0]) ? firstNameCase(words[0]) : null;
}
const validFirst = (w) => {
  const x = String(w || '').replace(/\./g, '');
  return /^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’\-]+$/.test(x) ? x : null;
};

/* THE ANSWER.
   { ok: true,  salutation: 'Mrs. Du Pienaar', title: 'Mrs.', lastName: 'Du Pienaar' }   a recorded title
   { ok: true,  salutation: 'Martha', title: null, lastName: 'Rick', firstNameOnly: true }  no title
   { ok: false, salutation: null, reason: 'LAST_NAME_NEEDED', words: 'CUSTOMER LAST NAME NEEDED' } */
export function customerSalutation(fullName, { title = null } = {}) {
  const needed = { ok: false, salutation: null, title: null, lastName: null,
    reason: LAST_NAME_NEEDED, words: LAST_NAME_NEEDED_WORDS };

  let s = String(fullName || '')
    .replace(/\([^)]*\)/g, ' ')                  /* "Robert (Bob) Smith" */
    .replace(/"[^"]*"|“[^”]*”/g, ' ')            /* 'Robert "Bob" Smith' */
    .replace(/[ \s]+/g, ' ').trim();
  if (!s) return needed;

  let recorded = normalizeTitle(title);
  let surnameFromComma = null;
  let firstWord = null;      /* the first name, or null when HSF has no first name */
  let lastWords = null;      /* the surname words, or null when HSF has no surname */

  /* "Smith, Lyle" and "Lyle Smith, Jr." — a comma either ends the name with a suffix or puts the
     surname first. */
  if (s.indexOf(',') !== -1) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    while (parts.length > 1 && parts[parts.length - 1].split(' ').every((w) => SUFFIXES.has(bare(w)))) {
      parts.pop();
    }
    if (parts.length >= 2) {
      surnameFromComma = parts[0];
      lastWords = surnameFromComma.split(' ').filter(Boolean);
      /* The surname part may still carry an honorific: "Mrs. Smith, Jane" is unusual but not
         worth mangling. */
      while (lastWords.length > 1 && normalizeTitle(lastWords[0])) {
        if (!recorded) recorded = normalizeTitle(lastWords[0]);
        lastWords.shift();
      }
      const given = parts[1].split(' ').filter((w) => w && !normalizeTitle(w));
      firstWord = validFirst(given[0]);
    } else s = parts[0] || '';
  }

  if (surnameFromComma === null) {
    const words = s.split(' ').filter(Boolean);
    /* SURNAME-ONLY SHAPES. When somebody typed a title ("Mr. Smith", "Dr. Lee") or a household word
       ("The Smith Family"), the one word left after it IS the surname: nobody writes
       "Mrs. Jane" or "The Cassius Family" meaning a first name. Without a title or household word a
       lone word is a first name. */
    let surnameOnly = false;
    /* An honorific typed into the name is a title somebody chose. */
    while (words.length && normalizeTitle(words[0])) {
      if (!recorded) recorded = normalizeTitle(words[0]);
      words.shift();
      surnameOnly = true;
    }
    let hadThe = false;
    if (words.length > 1 && bare(words[0]) === 'the') { words.shift(); hadThe = true; }
    /* Suffixes, household words, and trailing tokens with no letters at all ("Mark Webb 2", a
       pasted order number), are not part of the surname. */
    while (words.length) {
      const w = words[words.length - 1];
      if (HOUSEHOLD.has(bare(w)) && words.length > 1) { words.pop(); surnameOnly = true; continue; }
      if (SUFFIXES.has(bare(w)) || !/[A-Za-zÀ-ɏ]/.test(w)) { words.pop(); continue; }
      break;
    }
    if (!words.length) return needed;
    if (words.length < 2 && !surnameOnly) {
      /* "Family", "The Smiths": a household, not a first name. */
      if (hadThe || HOUSEHOLD.has(bare(words[0]))) return needed;
      firstWord = validFirst(words[0]);
      if (!firstWord) return needed;
    } else if (words.length < 2) {
      lastWords = words;               /* "Mr. Smith", "The Smith Family": the one word is the surname */
    } else {
      let start = words.length - 1;
      /* After a title the first word may itself be a particle: "Mr. Du Pienaar". */
      const floor = surnameOnly ? 0 : 1;
      while (start - 1 >= floor && PARTICLES.has(bare(words[start - 1]))) start--;
      lastWords = words.slice(start);
      firstWord = start > 0 ? validFirst(words[0]) : null;
    }
  }

  /* An initial is not a name: "Lyle S." has no surname to say. */
  let last = null;
  if (lastWords && lastWords.length) {
    const core = lastWords.join('').replace(/\./g, '');
    if (/[A-Za-zÀ-ɏ]/.test(core) && !/^[A-Za-zÀ-ɏ]$/.test(core)) last = lastWords.join(' ');
  }

  /* A surname is capitalised word by word: a one-case word is title-cased, a mixed-case word is the
     person's own spelling ("Dave smith" is "Smith", "Nico du Pienaar" keeps "du Pienaar"). */
  if (last) last = lastNameCase(last.split(' '));

  /* 1. A title HSF has, and a surname: "Mrs. Smith". */
  if (recorded && last) {
    return { ok: true, salutation: recorded + ' ' + last, title: recorded, lastName: last, reason: null, words: null };
  }
  if (!firstWord) return needed;
  const nm = firstNameCase(firstWord);
  /* 2. A title HSF has and only a first name (owner rule 2026-10-03, "Miss Nancy"): Mrs./Ms./Miss
        read "Miss Nancy", Mr. "Mr. Cassius". */
  if (recorded) {
    const ft = ['Mrs.', 'Ms.', 'Miss'].includes(recorded) ? 'Miss' : recorded;
    return { ok: true, salutation: ft + ' ' + nm, title: ft, lastName: last, firstNameOnly: true, reason: null, words: null };
  }
  /* 3. No title anywhere: the first name alone. Never "Mr." or "Ms." from a guess. */
  return { ok: true, salutation: nm, title: null, lastName: last, firstNameOnly: true, reason: null, words: null };
}

/* Convenience for the common case: the salutation string, or null when a last name is needed. */
export function salutationOrNull(fullName, opts) {
  const a = customerSalutation(fullName, opts);
  return a.ok ? a.salutation : null;
}

/* THE ORDER'S OWN WAY OF ASKING. Most callers hold an order row. */
export function salutationForOrder(order) {
  return customerSalutation(order && order.customer_name, { title: order && order.title });
}

/* NO EM DASH IN A CUSTOMER DRAFT (owner rule). Exported so every template's test asserts the
   same thing, and so a template can strip one that arrives from a name or a note. */
export const EM_DASH = /\u2014/;
export function withoutEmDash(text) {
  return text === null || text === undefined ? text : String(text).replace(/\s*\u2014\s*/g, ', ');
}
