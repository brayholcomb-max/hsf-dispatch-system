/* HOW HSF ADDRESSES A CUSTOMER (FIELD RELIABILITY SPRINT 1, owner rule 2026-09-25).

   THE RULE. Every customer-facing HSF contact addresses the customer as "Mr. " + LAST NAME.
   Never the first name. This supersedes the older policy ("first name only, never guess a Mr. or
   Mrs."), which several templates each implemented with their own `split(/\s+/)[0]`. Seven copies
   of one decision is how a text goes out saying "Hi Nico" after the owner has said "Mr. Du
   Pienaar": so the decision now lives here, once, and every template asks it.

   NEVER INVENT A LAST NAME. A single-word name ("Cassius"), a blank one, or a surname that is only
   an initial ("Lyle S.") has no last name HSF can honestly use. The answer is then an explicit
   LAST_NAME_NEEDED result, and callers must say CUSTOMER LAST NAME NEEDED to the Operator instead
   of drafting copy. "Mr. Cassius" would address a man by his first name and look deliberate.

   A TITLE SOMEBODY TYPED IS KEPT. The order has a `title` field and the stop editor offers Mr.,
   Mrs., Ms. and Dr. When a person recorded one of those on purpose, it outranks the default:
   the rule exists so HSF is formal and uses the surname, and overriding a recorded "Mrs." with
   "Mr." would be the one mistake worse than a first name. With nothing recorded, it is "Mr.".

   A BROWSER COPY LIVES IN sop-data.js (HSF.customerSalutation), because the Driver app is a
   classic script and cannot import this module. tests/backend/customer-name.test.mjs runs the
   same table of names through both so they cannot drift. Change one, change the other. */

export const LAST_NAME_NEEDED = 'LAST_NAME_NEEDED';
/* What the Operator reads when a draft cannot be written. One string, so every screen says it
   the same way and a test can look for it. */
export const LAST_NAME_NEEDED_WORDS = 'CUSTOMER LAST NAME NEEDED';

export const DEFAULT_TITLE = 'Mr.';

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

/* THE ANSWER.
   { ok: true,  salutation: 'Mr. Du Pienaar', title: 'Mr.', lastName: 'Du Pienaar' }
   { ok: false, salutation: null, reason: 'LAST_NAME_NEEDED', words: 'CUSTOMER LAST NAME NEEDED' } */
export function customerSalutation(fullName, { title = null } = {}) {
  const needed = { ok: false, salutation: null, title: null, lastName: null,
    reason: LAST_NAME_NEEDED, words: LAST_NAME_NEEDED_WORDS };

  let s = String(fullName || '')
    .replace(/\([^)]*\)/g, ' ')                  /* "Robert (Bob) Smith" */
    .replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, ' ')            /* 'Robert "Bob" Smith' */
    .replace(/[\u00a0\s]+/g, ' ').trim();
  if (!s) return needed;

  let recorded = normalizeTitle(title);
  let surnameFromComma = null;

  /* "Smith, Lyle" and "Lyle Smith, Jr." — a comma either ends the name with a suffix or puts the
     surname first. */
  if (s.indexOf(',') !== -1) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    while (parts.length > 1 && parts[parts.length - 1].split(' ').every((w) => SUFFIXES.has(bare(w)))) {
      parts.pop();
    }
    if (parts.length >= 2) surnameFromComma = parts[0];
    else s = parts[0] || '';
  }

  let words;
  if (surnameFromComma !== null) {
    words = surnameFromComma.split(' ').filter(Boolean);
    /* The surname part may still carry an honorific: "Mrs. Smith, Jane" is unusual but not
       worth mangling. */
    while (words.length && normalizeTitle(words[0]) && words.length > 1) {
      if (!recorded) recorded = normalizeTitle(words[0]);
      words.shift();
    }
  } else {
    words = s.split(' ').filter(Boolean);
    /* SURNAME-ONLY SHAPES. When somebody typed a title ("Mr. Smith", "Dr. Lee") or a household
       word ("The Smith Family"), the one word left after it IS the surname: nobody writes
       "Mrs. Jane" or "The Cassius Family" meaning a first name. Without a title or household word a
       lone word is still a first name, and still LAST NAME NEEDED. */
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
      if (SUFFIXES.has(bare(w)) || !/[A-Za-z\u00C0-\u024F]/.test(w)) { words.pop(); continue; }
      break;
    }
    /* One word is a first name or a nickname, never a surname HSF may use, unless a title or a
       household word said it is the surname. */
    if (!words.length) return needed;
    /* NO LAST NAME, A FIRST NAME (owner rule 2026-10-03, "Miss Nancy"). HSF often does not know a
       surname, and refusing to draft left those customers with no text at all. The first name is
       used with the title a person recorded: Mrs./Ms./Miss read "Miss Nancy", Mr. "Mr. Cassius",
       Dr. "Dr. Lee". With no title recorded it is the first name alone: HSF cannot tell Miss from
       Mr., and "Mr. Nancy" would be the worse mistake. */
    if (words.length < 2 && !surnameOnly) {
      /* "Family", "The Smiths": a household, not a first name. */
      if (hadThe || HOUSEHOLD.has(bare(words[0]))) return needed;
      const first = /^[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'\u2019\-]+$/.test(words[0].replace(/\./g, ''))
        ? words[0].replace(/\./g, '') : null;
      if (!first) return needed;
      const nm = (first === first.toLowerCase() || first === first.toUpperCase()) ? titleCase(first) : first;
      /* OWNER RULE 2026-10-05 (supersedes "Miss Nancy" of 10/3): a first name only is greeted
         "Hey Mr. <First>," or "Hey Ms. <First>," with the STORED title — Mrs., Ms. and Miss all
         read Ms. on a first name; Mr. and Dr. are kept. WITH NO TITLE STORED the existing default
         stands: the first name alone ("Hey Nancy,"), because DEFAULT_TITLE "Mr." would guess a
         man's title for a woman's first name (the 10/3 reason, unchanged). */
      const ft = recorded ? (['Mrs.', 'Ms.', 'Miss'].includes(recorded) ? 'Ms.' : recorded) : null;
      const sal = ft ? ft + ' ' + nm : nm;
      return { ok: true, salutation: sal, title: ft, lastName: null, firstNameOnly: true,
        greeting: 'Hey ' + sal, reason: null, words: null };
    }
    let start = words.length - 1;
    /* After a title the first word may itself be a particle: "Mr. Du Pienaar" is not Mr. Pienaar. */
    const floor = surnameOnly ? 0 : 1;
    while (start - 1 >= floor && PARTICLES.has(bare(words[start - 1]))) start--;
    words = words.slice(start);
  }

  /* An initial is not a name: "Lyle S." cannot be addressed as "Mr. S.". */
  const core = words.join('').replace(/\./g, '');
  if (!/[A-Za-z\u00C0-\u024F]/.test(core) || /^[A-Za-z\u00C0-\u024F]$/.test(core)) return needed;

  const typedInOneCase = (() => {
    const raw = String(fullName || '').replace(/[^A-Za-z\u00C0-\u024F]/g, '');
    return raw === raw.toLowerCase() || raw === raw.toUpperCase();
  })();
  let last = words.join(' ');
  if (typedInOneCase) last = titleCase(last);
  /* After "Mr." the surname starts a word, so a leading particle is capitalised: "Mr. Du Pienaar"
     either way, and "Mr. de la Cruz" stays as the person spelled it when they used mixed case. */
  const t = recorded || DEFAULT_TITLE;
  return { ok: true, salutation: t + ' ' + last, title: t, lastName: last, greeting: 'Hi ' + t + ' ' + last,
    reason: null, words: null };
}

/* THE OPENING WORDS OF A CUSTOMER TEXT (owner rule 2026-10-05), one place for every template:
     surname known      "Hi Mr. Smith"      (the 9/25 rule)
     first name only    "Hey Ms. Nancy"     with the stored title; no title: "Hey Nancy"
     nothing usable     null                the caller says CUSTOMER LAST NAME NEEDED
   Templates add the comma. Never invents a name. */
export function greetingFor(answer) {
  if (!answer || !answer.ok || !answer.salutation) return null;
  return (answer.firstNameOnly ? 'Hey ' : 'Hi ') + answer.salutation;
}
export function customerGreeting(fullName, opts) {
  return greetingFor(customerSalutation(fullName, opts));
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
