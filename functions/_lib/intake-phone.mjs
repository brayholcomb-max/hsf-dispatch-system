/* THE PHONE ON A SHEET ROW, READ ONCE, SAID OUT LOUD WHEN IT IS NOT A PHONE (phone-plain-text-1, 2026-11-01).

   The website's order script appends each order the way a person types into a cell, so a phone typed
   "+1 (678) 5550107" was stored as a formula, failed to parse, and the sheet cell said
   "#ERROR! (Formula parse error.)". The bridge stored that string as Anna's phone (ord_29fa421463704c0691d9):
   no text could reach her, and nothing on any screen said so.

   Three outcomes, never a guess:
     - a US number in any spelling ("+1 (678) 555-0107", "678.555.0107", 16785550107, "770 555-0109")
       is stored as its 10 digits, the shape every phone match in HSF already compares on;
     - a spreadsheet error ("#ERROR!", "#NAME?", "#VALUE!", ...) is NOT a phone: nothing is stored, and the
       caller raises it for a person, who has the customer's typed number in the order email;
     - anything else with a phone in it that is not ten US digits ("7879", "+880 1783 481487",
       "678-555-0107 ext 2") is kept exactly as written, because a person can still read it, and raised too.

   A blank cell is just blank: the website requires a phone, and the old form's rows without one are already
   handled by the no-phone rules downstream. */

const SHEET_ERROR = /^#(?:ERROR!|NAME\?|VALUE!|REF!|N\/A|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|LOADING)/i;

export function isSheetError(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  return SHEET_ERROR.test(s) || /formula parse error/i.test(s);
}

/* { phone, problem, raw }:  phone is what to store (null = store nothing), problem is null when it read cleanly,
   'SHEET_ERROR' or 'NOT_TEN_DIGITS' otherwise, raw is the cell as it arrived (trimmed). */
export function readIntakePhone(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return { phone: null, problem: null, raw: '' };
  if (isSheetError(s)) return { phone: null, problem: 'SHEET_ERROR', raw: s };
  let digits = s.replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
  if (digits.length === 10 && !/[a-z]/i.test(s.replace(/^\s*tel:/i, ''))) return { phone: digits, problem: null, raw: s };
  return { phone: s, problem: 'NOT_TEN_DIGITS', raw: s };
}

/* The sentence Lyle reads on the order's intake card. Plain words, the raw cell quoted so he can see it. */
export function phoneProblemLine(read) {
  if (!read || !read.problem) return null;
  if (read.problem === 'SHEET_ERROR') {
    return 'The phone did not come through: the order sheet shows "' + read.raw + '" instead of a number ' +
      '(a phone typed with a leading + or = is read by the sheet as a formula). No phone was saved. ' +
      'Copy it from the order email and add it to the order before any text goes out.';
  }
  return 'The phone "' + read.raw + '" is not a 10-digit US number, so texts to it may not arrive. ' +
    'It was saved exactly as written: check it with the order email and correct it on the order.';
}
