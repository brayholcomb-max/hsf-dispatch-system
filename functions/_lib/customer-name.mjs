/* HOW HSF ADDRESSES A CUSTOMER (owner rule, FINAL 2026-10-12; restores the 2026-10-08 rule and
   supersedes the 2026-10-09 "never infer" rule).

   THE RULE.
     1. A title HSF actually has wins. It is recorded on the order (`title`), or typed into the name
        ("Mrs. Smith", "Dr. Lee"), and it is used with the LAST name: "Mrs. Smith". A recorded title
        outranks a typed one.
     2. NO title, and the first name is OBVIOUSLY male or female (OBVIOUS_MALE_NAMES /
        OBVIOUS_FEMALE_NAMES below) and the name has a usable last name: "Mr. <Last>" /
        "Ms. <Last>". "Silas Mercer" is "Mr. Mercer", "Martha Rimm" is "Ms. Rimm". The answer
        carries `inferred: true` so a screen can say the title came from the name, and every
        Operator text sheet stays editable.
     3. Anything else is the FIRST name, capitalised properly: an ambiguous or unisex name (Pat,
        Jordan, Taylor, Casey, Chris, Kris, Jamie, Kelly, Robin...), a name nobody has listed,
        initials ("JP", "TJ"), a household or a couple ("The Smith Family", "Lyle and Mary Smith"),
        or a name with no usable last name ("Nancy"). A name typed in one case is title-cased;
        mixed case is the person's own spelling and is kept ("DeShawn"). Only an all-caps first
        name of exactly two letters ("JP", "TJ") is kept as typed; "BOB" is "Bob". The same holds
        word by word for a surname and after a hyphen or apostrophe.
     - a first name only (or an initial-led name like "Lyle S.") WITH a recorded title keeps the
       earlier owner rule: "Mr. Cassius", "Miss Nancy". A first name alone with NO title is never
       given one ("Nancy").
     - the production defect this once replaced: a customer named Martha went out as "Mr. Rimm"
       because DEFAULT_TITLE was 'Mr.'. It is null: `x || DEFAULT_TITLE` yields no title, and the
       only titles HSF puts on a name it was not given are the two on the curated lists below.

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
   same table of names through both, with and without a title, and compares the whole answer
   (including `inferred`) and the two name lists. Change them together. */

export const LAST_NAME_NEEDED = 'LAST_NAME_NEEDED';
/* What the Operator reads when a draft cannot be written. One string, so every screen says it
   the same way and a test can look for it. */
export const LAST_NAME_NEEDED_WORDS = 'CUSTOMER LAST NAME NEEDED';

/* NO DEFAULT TITLE. Null on purpose: a title is never a blanket default. The only titles HSF
   supplies itself come from the curated name lists below (owner rule 2026-10-12). */
export const DEFAULT_TITLE = null;

/* THE OBVIOUS GUESSES (owner 2026-10-08, restored 2026-10-12). Common first names that are CLEARLY
   one sex in the United States, and nothing else. A name used for both (Jordan, Taylor, Casey,
   Riley, Morgan, Jamie, Alex, Cameron, Avery, Quinn, Dana, Robin, Sam, Pat, Chris, Kris, Lee, Kelly,
   Leslie, Terry, Tracy, Shannon, Jesse, Drew, Sidney, Kim, Jean, Ashley, Devon, Skyler, Reese,
   Peyton, Alexis, Stacy...) is NOT here, and neither is a name nobody has listed. Add a name only
   when you would bet your own greeting on it. Lower case; matched on the whole first name only
   ("mary-jo" is not "mary"). The Driver copy in sop-data.js carries the same two lists and the
   parity test compares them. */
export const OBVIOUS_MALE_NAMES = (
  'james lyle robert michael william david richard joseph thomas charles christopher daniel garrick anthony mark donald ' +
  'steven paul ansel joshua kenneth kevin brian george edward ronald timothy jason jeffrey ryan jacob gary nicholas ' +
  'eric jonathan stephen larry justin scott brandon benjamin samuel gregory frank alexander raymond patrick jack dennis ' +
  'jerry tyler aaron jose adam nathan henry douglas zachary peter kyle walter ethan jeremy harold keith christian roger ' +
  'noah gerald carl silas alton arthur lawrence dylan bryan joe billy bruce albert willie gabriel ' +
  'lowell alan juan wayne roy ralph randy eugene vincent russell elijah louis bobby philip johnny bradley cassius ' +
  'mason caleb luke owen evan cole conrad colby wyatt hunter landon carter grayson jaxon lucas liam oliver ' +
  'rusty dave mike tom jim bob bill steve tim tony greg jeff chuck rick doug hank stan simon victor wade zeke gus ian ' +
  'ben dan don ron ted ray earl neil glenn todd shane clint grant trevor travis troy chad brent derek dustin ' +
  'marcus wendell lloyd leonard floyd howard calvin clifford herbert melvin norman warren leroy lester homer ' +
  'shawn colin will brad kirk dean jay darren gavin nolan joel marvin dwight luis carlos miguel jorge pedro'
).split(/\s+/).filter(Boolean);
export const OBVIOUS_FEMALE_NAMES = (
  'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty margaret sandra ' +
  'kimberly emily donna michelle carol amanda dorothy melissa deborah stephanie rebecca sharon laura cynthia kathleen ' +
  'amy angela shirley anna brenda pamela emma nicole helen samantha katherine christine debra rachel carolyn janet ' +
  'catherine maria heather diane ruth julie olivia joyce virginia victoria lauren christina joan evelyn judith ' +
  'megan andrea cheryl hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice abigail ' +
  'alice judy sophia grace denise amber doris marilyn danielle beverly isabella theresa diana natalie brittany ' +
  'charlotte marie kayla lori ella faith faye hope iris rita tess una yvonne holly lena rosa priya marta ' +
  'clara paula wendy gail gwen tina tammy vicki wanda beth ellen erin kristen kristin leah nora norma peggy ' +
  'penny phyllis ramona renee roberta rhonda sally sue sylvia terri vanessa velma vera wilma jane jill joanne ' +
  'molly nina pam patty sherry shelly connie carla dawn eileen elaine florence harriet irene lillian loretta mabel ' +
  'mildred pauline rosemary stella ada audrey bonnie cora edith ethel esther lucille lucy ruby ava mia chloe zoe lily ' +
  'hailey ariana brooke paige sadie piper maya naomi doreen kathy katie kate cindy debbie'
).split(/\s+/).filter(Boolean);
const MALE_SET = new Set(OBVIOUS_MALE_NAMES);
const FEMALE_SET = new Set(OBVIOUS_FEMALE_NAMES);

/* The title a first name earns ('Mr.' / 'Ms.'), or null when it is ambiguous, initials, or simply
   not on the lists. */
export function obviousTitleFor(firstName) {
  const n = String(firstName || '').trim().toLowerCase().replace(/[^a-z\u00e0-\u024f'\u2019\-]/g, '');
  if (!n || n.length < 3) return null;
  const male = MALE_SET.has(n), female = FEMALE_SET.has(n);
  return male && !female ? 'Mr.' : (female && !male ? 'Ms.' : null);
}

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
   { ok: true,  salutation: 'Ms. Rimm', title: 'Ms.', lastName: 'Rick', inferred: true }     title from the name
   { ok: true,  salutation: 'Pat', title: null, lastName: 'Smith', firstNameOnly: true }       ambiguous name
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
  /* A couple ("Lyle and Mary Smith", "Tom & Jane Lee") or a household ("The Smith Family") is not one
     man or one woman: no title is read from the first name. */
  let noInference = /(\s(and|&)\s|[&+\/])/i.test(s);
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
    if (words.length > 1 && bare(words[0]) === 'the') { words.shift(); hadThe = true; noInference = true; }
    /* Suffixes, household words, and trailing tokens with no letters at all ("Mark Webb 2", a
       pasted order number), are not part of the surname. */
    while (words.length) {
      const w = words[words.length - 1];
      if (HOUSEHOLD.has(bare(w)) && words.length > 1) { words.pop(); surnameOnly = true; noInference = true; continue; }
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
    return { ok: true, salutation: recorded + ' ' + last, title: recorded, lastName: last, inferred: false, reason: null, words: null };
  }
  /* 1b. NO title, a surname, and a first name that is OBVIOUSLY a man's or a woman's (owner rule
         2026-10-12): "Mr. Mercer", "Ms. Rimm". Marked `inferred` so a screen can show where it came from. */
  if (!recorded && last && firstWord && !noInference) {
    const g = obviousTitleFor(firstWord);
    if (g) return { ok: true, salutation: g + ' ' + last, title: g, lastName: last, inferred: true, reason: null, words: null };
  }
  if (!firstWord) return needed;
  const nm = firstNameCase(firstWord);
  /* 2. A title HSF has and only a first name (owner rule 2026-10-03, "Miss Nancy"): Mrs./Ms./Miss
        read "Miss Nancy", Mr. "Mr. Cassius". */
  if (recorded) {
    const ft = ['Mrs.', 'Ms.', 'Miss'].includes(recorded) ? 'Miss' : recorded;
    return { ok: true, salutation: ft + ' ' + nm, title: ft, lastName: last, firstNameOnly: true, inferred: false, reason: null, words: null };
  }
  /* 3. No title anywhere and no obvious first name: the first name alone. Never "Mr." or "Ms." for an
        ambiguous, unlisted or initial-only name, or for a first name with no surname. */
  return { ok: true, salutation: nm, title: null, lastName: last, firstNameOnly: true, inferred: false, reason: null, words: null };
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
