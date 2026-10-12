/* THE NAME ANYONE MAY READ (livefix-2, App Store privacy fix).

   The pairing picker is public by design: a phone with no credential yet has to be able to show a driver
   "which one is you". Until now it showed every active driver's FULL name. Drivers are high school
   students, so the public list is now first name plus last initial only ("Warrick C."), and nothing else.

   RULES
     * "Warrick Chalmers"        -> "Warrick C."
     * "Mary Ann Smith"    -> "Mary S."      (first word and last word; a trailing Jr./Sr./II/III is ignored)
     * "Cher"              -> "Cher"         (one word stays as it is)
     * Two drivers whose short names would be the same get more letters of the last name until they differ:
       "Warrick Chalmers" + "Warrick Cox" -> "Warrick Ch." + "Warrick Co.". If the full last name still collides (two
       drivers with the same full name, or "Warrick Chalmers" next to "Warrick Cheeks"), the shorter one is shown as
       far as it goes and a number is added to whatever is still identical: "Warrick Chalmers (2)".
     * Deterministic: the same roster always gives the same labels, in the order the rows are given.

   This file only builds the label. Which rows are listed (active, delivery drivers) is decided by the
   query in pair-request.js. The label is for display; the opaque driver id is what pairing uses. */

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

function words(displayName) {
  return String(displayName || '').trim().split(/\s+/).filter(Boolean);
}

/** { first, last } where last is '' for a one-word name. */
function splitName(displayName) {
  const w = words(displayName);
  while (w.length > 2 && SUFFIXES.has(w[w.length - 1].toLowerCase().replace(/[^a-z]/g, ''))) w.pop();
  if (w.length === 0) return { first: '', last: '' };
  if (w.length === 1) return { first: w[0], last: '' };
  return { first: w[0], last: w[w.length - 1] };
}

function label(parts, letters) {
  if (!parts.last) return parts.first;
  const chars = Array.from(parts.last);
  const shown = chars.slice(0, Math.min(letters, chars.length)).join('');
  const upper = shown.charAt(0).toUpperCase() + shown.slice(1);
  /* A period marks an abbreviation; a surname shown in full has none to mark. */
  return parts.first + ' ' + upper + (letters < chars.length ? '.' : '');
}

/** Short, unique labels for a list of display names, in the same order. */
export function publicNames(displayNames) {
  const parts = displayNames.map(splitName);
  const letters = parts.map(() => 1);
  const key = (i) => label(parts[i], letters[i]).toLowerCase();

  /* Grow the last-name prefix of every driver whose label is shared, until nobody shares or nobody can grow. */
  for (let round = 0; round < 64; round++) {
    const seen = new Map();
    parts.forEach((_, i) => {
      const k = key(i);
      if (!seen.has(k)) seen.set(k, []);
      seen.get(k).push(i);
    });
    let grew = false;
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      for (const i of group) {
        if (parts[i].last && letters[i] < Array.from(parts[i].last).length) { letters[i] += 1; grew = true; }
      }
    }
    if (!grew) break;
  }

  const out = parts.map((p, i) => label(p, letters[i]));
  /* Whatever is still identical (the same full name twice) gets a number, so the picker never shows two
     identical rows. The first one keeps the bare label. */
  const count = new Map();
  return out.map((l) => {
    const k = l.toLowerCase();
    const n = (count.get(k) || 0) + 1;
    count.set(k, n);
    return n === 1 ? l : l + ' (' + n + ')';
  });
}
