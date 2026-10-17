/* THE CANONICAL CUSTOMER GREETING (owner rules 2026-10-06; customer-messaging-1).

   ONE RESOLVER, DEPENDENCY-FREE, SHARED. This file imports nothing, so the server (through
   functions/_lib/customer-name.mjs, which re-exports it) uses it now, and the Driver app can import it
   in its next release (docs/DRIVER_GREETING_INTEGRATION.md). It is NOT in the Driver's served or
   precached files today: customer-messaging-1 changes no Driver file (Driver 4.20.0 / v52).

   THE RULE (owner, FINAL 2026-10-12: restores the 2026-10-08 "obvious guesses" and supersedes the 2026-10-09 "never infer").
     - A RECORDED title (on the order, typed into the name, or carried from the same customer's earlier orders,
       see functions/_lib/title-carryover.mjs) + a usable surname: "Mr. Smith", "Ms. O'Brannigan". The recorded title wins.
     - A recorded title with only a first name: "Mr. Dave", "Ms. Nancy" (owner 2026-10-05, 10-06). A title is
       never put before a first name unless somebody recorded it.
     - NO recorded title, a usable surname, and a first name on the curated OBVIOUS_MALE_NAMES / OBVIOUS_FEMALE_NAMES lists:
       "Mr. <Last>" / "Ms. <Last>" ("Silas McFarrow" is "Mr. McFarrow", "Martha Rimm" is "Ms. Rimm"). The answer carries
       `inferred: true` so a screen can say where the title came from; every Operator text stays editable.
     - Anything else with no recorded title is the first name alone ("Hi Nancy", "Hi Pat"): an unisex or unlisted name, initials
       ("JP"), a couple ("Lyle and Mary Smith"), a household ("The Smith Family"), or a first name with no surname.
     - No first name, a surname, and no recorded title: CUSTOMER NAME REQUIRED (nothing honest to say).
     - Nothing usable at all: CUSTOMER NAME REQUIRED, and the draft is blocked.
     - Owner-generated drafts open "Hi " + the greeting ("Hi Nancy", "Hi Mr. Smith"): see openerFor().
     - Names are capitalized properly at render (properCase); stored data is never rewritten.

   TITLES ARE A REGISTRY, ONLY Mr. AND Ms. ACTIVE (owner 2026-10-06). "Dr." is known to the model but not
   active: stored "Dr." data reads as NO KNOWN TITLE and no screen offers it. A legacy "Mrs."/"Miss" is a
   Ms. somebody chose. Turning another title on is one line in TITLE_REGISTRY plus the pickers.

   PLACEHOLDER SURNAMES ARE NO SURNAME. "Unknown", "N/A", "NA", "TBD", "none", "-" and a blank. */

export const NAME_REQUIRED = 'NAME_REQUIRED';
/* What the Operator reads when a draft cannot be written. One string, so every screen says it the
   same way and a test can look for it. */
export const NAME_REQUIRED_WORDS = 'CUSTOMER NAME REQUIRED';
/* The old names, kept so every caller keeps compiling. They mean the new thing. */
export const LAST_NAME_NEEDED = NAME_REQUIRED;
export const LAST_NAME_NEEDED_WORDS = NAME_REQUIRED_WORDS;

/* NO DEFAULT TITLE (owner rule 2026-10-06). Null on purpose: `x || DEFAULT_TITLE` yields no title. */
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

/* THE TITLE REGISTRY. `active` titles are greeted with and offered by pickers; an inactive one is
   recognised (so it is never read as a first name) and treated as NO KNOWN TITLE. */
export const TITLE_REGISTRY = Object.freeze({
  'Mr.': { active: true, aliases: ['mr', 'mister'] },
  'Ms.': { active: true, aliases: ['ms', 'mrs', 'miss'] },
  'Dr.': { active: false, aliases: ['dr', 'doctor'] }
});
/* What the order sheet's picker offers, and the only values a stored title may take. */
export const TITLE_CHOICES = Object.freeze(Object.keys(TITLE_REGISTRY).filter((t) => TITLE_REGISTRY[t].active));

/* Recorded or typed honorifics, mapped through the registry. An inactive title maps to null: it IS an
   honorific (so it is not read as a first name) but it is not a title HSF greets with. */
const HONORIFICS = (() => {
  const m = {};
  for (const [t, def] of Object.entries(TITLE_REGISTRY)) for (const a of def.aliases) m[a] = def.active ? t : null;
  return m;
})();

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
/* ONE WORD, PROPERLY CAPITALIZED (ported from ops-release-2, owner 2026-10-08). A word typed in one
   case ("dave", "DAVE", "o'neil") is title-cased; a word in mixed case is the person's own spelling and
   is kept ("McDonald", "DeShawn"), except that a lower-case letter straight after a hyphen or apostrophe
   in a word that starts with a capital is lifted ("Mary-kate" is "Mary-Kate", "O'neil" is "O'Neil"). */
function properWord(word) {
  const w = String(word);
  if (!/[A-Za-zÀ-ɏ]/.test(w)) return w;
  if (w === w.toLowerCase() || w === w.toUpperCase()) return titleCase(w);
  /* An ALL-CAPS segment of two or more letters before the separator ("SMITH-jones") is deliberate: kept. */
  if (/^[A-ZÀ-Þ]/.test(w)) return w.replace(/([A-Za-zÀ-ɏ]+)([\-'’])([a-zà-ÿ])/g,
    (m, pre, sep, c) => (pre.length > 1 && pre === pre.toUpperCase()) ? m : pre + sep + c.toUpperCase());
  return w;
}
/* A name PART, word by word. A lower-case surname particle ("de", "van") keeps its case when a later
   word carries the name in its own mixed case ("de la Cruz", "van der Benning"). */
export function properCase(part) {
  if (part === null || part === undefined || part === '') return part;
  const list = String(part).split(' ');
  return list.map((w, i) => (i < list.length - 1 && PARTICLES.has(bare(w)) && w === w.toLowerCase()
    && list.slice(i + 1).some((x) => x !== x.toLowerCase())) ? w : properWord(w)).join(' ');
}
/* A FIRST NAME: as properCase, except an ALL-CAPS name of exactly two letters ("JP", "TJ") looks like
   initials and is kept as typed. "BOB" is "Bob". */
function firstNameCase(word) {
  const w = String(word);
  const letters = w.replace(/[^A-Za-zÀ-ɏ]/g, '');
  if (letters.length === 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return w;
  return properWord(w);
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
  /* A couple ("Lyle and Mary Smith", "Tom & Jane Lee") or a household ("The Smith Family") is not one man or one
     woman: no title is read from the first name. */
  let noInference = /(\s(and|&)\s|[&+\/])/i.test(String(fullName || ''));
  const out = (first, last) => ({ first_name: (first ? firstNameCase(first) : null), last_name: properCase(last) || null,
    title: recordedField || typed || null, no_inference: noInference });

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
  if (words.length > 1 && bare(words[0]) === 'the') { words.shift(); hadThe = true; noInference = true; }
  /* Suffixes, household words, placeholders and tokens with no letters ("Mark Webb 2") are not
     part of the surname. */
  let household = false;
  while (words.length) {
    const w = words[words.length - 1];
    if (HOUSEHOLD.has(bare(w)) && words.length > 1) { words.pop(); household = true; noInference = true; continue; }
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

/* The first name of a full name, properly capitalized, for a LABEL or a draft that holds only the first
   word ("Check in with Dave"). Leading honorifics are skipped. Null for a blank name or a placeholder. */
export function properFirstName(fullName) {
  const words = String(fullName || '').replace(/[ \s]+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length > 1 && isHonorific(words[0])) words.shift();
  return words.length && !isHonorific(words[0]) && !isPlaceholderName(words[0]) ? firstNameCase(words[0]) : null;
}

/* THE GREETING, decided once.
   { ok: true,  salutation: 'Mr. Smith', kind: 'TITLE_SURNAME', title: 'Mr.', lastName, firstName }
   { ok: true,  salutation: 'Ms. Rimm',  kind: 'TITLE_SURNAME', title: 'Ms.', inferred: true, ... }   (obvious first name, no title recorded)
   { ok: true,  salutation: 'Nancy',     kind: 'FIRST_NAME', firstNameOnly: true, title: null, ... }
   { ok: false, salutation: null, reason: 'NAME_REQUIRED', words: 'CUSTOMER NAME REQUIRED' } */
export function greetingFromParts(parts) {
  const p = parts || {};
  const t = TITLE_CHOICES.includes(p.title) ? p.title : null;
  const base = { first_name: p.first_name || null, last_name: p.last_name || null, title_known: t, inferred: false };
  if (t && p.last_name) {
    return { ok: true, salutation: t + ' ' + p.last_name, kind: 'TITLE_SURNAME', title: t,
      lastName: p.last_name, firstName: p.first_name || null, firstNameOnly: false, reason: null, words: null, ...base };
  }
  /* NO recorded title, a usable surname and an OBVIOUSLY gendered first name (owner 2026-10-12): "Mr. McFarrow", "Ms. Rimm".
     `inferred` says the title came from the name; `title_known` stays null because nobody recorded one. */
  if (!t && p.last_name && p.first_name && !p.no_inference) {
    const g = obviousTitleFor(p.first_name);
    if (g) {
      return { ok: true, salutation: g + ' ' + p.last_name, kind: 'TITLE_SURNAME', title: g,
        lastName: p.last_name, firstName: p.first_name, firstNameOnly: false, reason: null, words: null, ...base, inferred: true };
    }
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

/* THE OPENER for an owner-generated draft (owner 2026-10-06): "Hi " + the greeting, or null. */
export function openerFor(fullName, opts) {
  const a = customerSalutation(fullName, opts);
  return a.ok ? 'Hi ' + a.salutation : null;
}

/* FOR THE DRIVER APP'S NEXT RELEASE (docs/DRIVER_GREETING_INTEGRATION.md): the name part a driver's text
   puts after "Good morning, " / "Thank you, ", or null for the neutral greeting. Same rule, same answer. */
export function driverGreetName(title, fullName) {
  const a = customerSalutation(fullName, { title });
  return a.ok ? a.salutation : null;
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
