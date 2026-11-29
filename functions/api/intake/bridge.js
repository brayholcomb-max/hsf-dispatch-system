/* /api/intake/bridge — where rows from the two order Sheets arrive.

   Called by a time-driven Apps Script, once a minute, with whatever it has not
   sent yet. Deliberately dumb and deliberately safe:

     * it never writes back to a Sheet and never deletes anything there,
     * the same row posted a hundred times produces one raw record,
     * a row it cannot understand is still STORED, then flagged for a human —
       losing an order because a form column changed is not an option,
     * canonicalization is the existing one, so two partial rows for the same
       customer still collapse into one delivery.

   Auth is a bridge secret, separate from the Operator token: the script that
   holds it can only post raw intake, and can read nothing.

     POST { source_id, spreadsheet_id, sheet_name, rows: [{ row_number, values }] }
     GET  → what this bridge is configured to accept (no secrets) */

import { handler, ok, badRequest, unauthorized, requireDb, readJson } from '../../_lib/http.mjs';
import { nowIso, newId, audit } from '../../_lib/db.mjs';
import { importRawOrder } from '../../_lib/orders.mjs';
import { quoteNewOrder } from '../../_lib/distance-on-arrival.mjs';
import { repairForNewOrders } from '../../_lib/route-repair-auto.mjs';
import { normalizeItems, priceItems, writeItemStatements, amountStatement, readItems }
  from '../../_lib/order-items.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { sha256Hex } from '../../_lib/auth.mjs';
import { eventsInBackground } from '../../_lib/operator-events.mjs';
import { syncOrderSyncHealth } from '../../_lib/obligations.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { geocoderFor, checkOpenOrders } from '../../_lib/address-truth.mjs';
import { readIntakePhone, phoneProblemLine } from '../../_lib/intake-phone.mjs';

const SOURCE_LABELS = { SOURCE_A: 'CURRENT WEBSITE', SOURCE_B: 'BACKUP FORM' };

/* Constant-time-ish comparison. The secret is high entropy, so this is belt and
   braces rather than the main defence. */
async function bridgeAuthorized(context) {
  const expected = context.env && context.env.HSF_BRIDGE_SECRET;
  if (!expected) return { ok: false, reason: 'NOT_CONFIGURED' };
  const header = (context.request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!header) return { ok: false, reason: 'MISSING' };
  const [a, b] = await Promise.all([sha256Hex(header), sha256Hex(expected)]);
  return { ok: a === b, reason: a === b ? null : 'WRONG' };
}

/* THE REAL WEBSITE'S COLUMNS, learned by sending an order through it.

   The live sheet's headers are: Submitted At, Status, Customer Name, Phone,
   Email, Delivery Address, Preferred Date, Time Window, Stacking, Stack
   Location, Access Notes, Line Items, Subtotal, Discount, Total, Has Custom,
   Payment Pref, Photo Confirm, Referral Source, Referred By, Order Notes, and
   some UTM columns.

   Matching is BY NEEDLE, MOST SPECIFIC FIRST — not by column order. That is the
   whole repair. The old code walked the columns and took the first one whose
   header contained any needle, so "notes" matched **Access Notes** (column 11)
   before **Order Notes** (column 21), and the customer's actual message was
   thrown away in favour of their gate code. Trying "order notes" before "notes"
   fixes that without needing the two columns to be in any particular order. */
const PACKAGE_NEEDLES = ['your order', 'line items', 'items', 'package', 'bundle', 'product'];
const FIELD_MAP = [
  ['customer_name', ['customer name', 'your name', 'full name', 'first and last', 'name', 'customer']],
  ['phone', ['phone', 'mobile', 'cell', 'contact number', 'number', 'contact']],
  ['email', ['email', 'e-mail']],
  ['address', ['delivery address', 'street address', 'address', 'street', 'location']],
  /* 'order' is deliberately NOT a needle here. It matched **Order Notes**, so
     the package was read from whatever the customer typed as a message — and
     because the old CUSTOM test was a substring, anyone who wrote the word
     "customer" got an order priced as CUSTOM at $0. That is how a real
     $109 delivery arrived worth nothing. */
  /* 'your order' FIRST (old-sheet-intake-1, 2026-10-16): the old Google Form ("Old Order to Check") asks
     "Your order" and answers Senior / Junior / Sophomore / Freshman. Nothing matched it, so its orders arrived
     with no package — or, worse, with whatever was typed into the add-on question below. No website header
     contains "your order", so the website is unaffected. */
  ['package', PACKAGE_NEEDLES],
  ['service', ['stacking', 'stacked', 'stack or dump', 'dumped', 'service', 'delivery type']],
  ['requested_date', ['preferred date', 'requested date', 'delivery date', 'date', 'when']],
  ['time_window', ['time window', 'window', 'time', 'morning', 'afternoon', 'preference']],
  ['placement_access', ['access notes', 'stack location', 'placement', 'where should', 'access', 'instructions', 'notes for driver']],
  ['notes', ['order notes', 'notes', 'comments', 'anything else', 'message']],
  ['payment_preference', ['payment pref', 'payment']]
];

/* A DELIVERY ADDRESS IS NEVER READ FROM THESE (LD-7, 2026-09-29).

   The address needles end in 'location', and the website has a "Stack
   Location" column. A customer who left Delivery Address blank and answered
   Stack Location arrived with "Back porch, by the woodshed" as the address the
   route drives to: an order that looked routable, slipped past every
   no-address guard (eligibility MISSING_ADDRESS, the plan's
   INCOMPLETE_ADDRESS, approval's NO_ADDRESS warning), and no longer matched the
   customer's twin row. "Email Address" matched 'address' the same way. Where
   the wood goes, how to get in and how to write to them are other answers;
   a missing address stays missing, and the existing guards say ADDRESS NEEDED. */
const NOT_A_FIELD = {
  address: ['stack', 'placement', 'where should', 'access', 'instructions', 'notes', 'email', 'e-mail'],
  /* THE OLD FORM'S QUESTIONS THAT LOOK LIKE FIELDS (old-sheet-intake-1, 2026-10-16). Its real headers:
     "Would you like to add any additional firewood packages to your order? ..." contains 'package' and was read
     as THE package, so "No" became the order (10/14). "Do you have any questions or concerns ... prefer a
     delivery date that is not listed above?" contains 'delivery date' and was read as the requested date, so a
     customer's question was stored as the day to deliver. The second-choice date is not the requested date, and
     no date or choice question is a time window ('preference' matched them). What these say goes to the notes. */
  package: ['additional', 'add any'],
  requested_date: ['second', '2nd', 'question', 'not listed'],
  time_window: ['date', 'choice']
};

/* Headers that look like a field but are not. "Timestamp" contains "time" and
   was being read as the customer's time preference — the sort of thing that
   silently produces an order claiming a delivery window of
   "2026-08-13 09:00:00". */
const NEVER_MAP = ['timestamp', 'submitted at', 'form submission'];

/* The website writes these when a customer leaves a field blank. They are not
   answers, and storing them means a driver reads "(n/a)" off their phone as if
   the customer had typed it. */
const PLACEHOLDERS = ['(none)', '(n/a)', '(not provided)', 'n/a', 'none', '-', '\u2014'];
const isBlank = (v) => v === null || v === undefined ||
  String(v).trim() === '' || PLACEHOLDERS.includes(String(v).trim().toLowerCase());

/* "1x Sophomore \u2014 $109", "2x Freshman, 1x Junior", or
   "Custom \u2014 Fill the space shown on arrival". The price in that string is
   deliberately IGNORED: HSF prices from its own standards, so a customer can
   never set what they owe, and a website pricing bug cannot become revenue. */
export function parseLineItems(raw) {
  const text = String(raw || '');
  const out = [];
  const re = /(\d+)\s*[x\u00d7]\s*(freshman|sophomore|junior|senior)/gi;
  let m;
  while ((m = re.exec(text))) {
    out.push({ package: m[2].toUpperCase(), quantity: Math.max(1, Number(m[1])) });
  }
  if (!out.length) {
    const one = /\b(freshman|sophomore|junior|senior)\b/i.exec(text);
    if (one) out.push({ package: one[1].toUpperCase(), quantity: 1 });
  }
  /* \bcustom\b, not indexOf('CUSTOM') — the substring test matched the word
     "customer" and turned ordinary sentences into custom orders.

     THE STICK COUNT IS THE ORDER (custom-order hotfix, 2026-09-16). The website writes a custom
     line as "Custom — ~120 sticks (est. $172.14, subject to change)", or, with no count,
     "Custom — Fill the space shown on arrival — …". This used to keep only the word Custom, so a
     customer who named 120 sticks arrived with no piece count, could not be priced, sat at $0 and
     was routed at a made-up size. The count is read from the number written before "sticks" or
     "pieces" — never from the price in the same text — and a custom line beside packages is kept
     too, instead of being dropped because a package line was found first. "Fill the space" has no
     count and still invents none. */
  const customAt = text.search(/\bcustom\b/i);
  if (customAt !== -1) {
    const tail = text.slice(customAt);
    const piecesMatch = /~?\s*(\d{1,5})\s*(?:sticks?|pieces?|pcs)\b/i.exec(tail.split('|')[0]);
    const pieces = piecesMatch ? Number(piecesMatch[1]) : null;
    out.push(pieces && pieces > 0
      ? { package: 'CUSTOM', quantity: 1, custom_pieces: pieces }
      : { package: 'CUSTOM', quantity: 1 });
  }
  return out;
}

/* "$287.62", "287.62", "$0" -> integer cents. Money is never carried as a
   float here: 287.62 * 100 is 28761.999999999996 in IEEE754, and a cent lost to
   binary rounding is exactly the class of bug this pass exists to remove. */
function money(cents) {
  if (cents === null || cents === undefined) return '(none)';
  const sign = cents < 0 ? '-' : '';
  const a = Math.abs(cents);
  return sign + '$' + Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');
}

export function centsFrom(raw) {
  if (raw === null || raw === undefined) return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!t || !/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  const neg = t.startsWith('-');
  const [whole, frac = ''] = t.replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return neg ? -cents : cents;
}

/* THE OLD FORM'S ANSWERS THAT ARE NOT AN ORDER FIELD (old-sheet-intake-1, owner 2026-10-16).

   "Old Order to Check" is the old website's Google Form, and customers still find it. Its rows are SOURCE_B. It asks
   who referred them, whether they want add-on packages, what questions they have, and two delivery choices — none
   of which is a column on the order. They used to be dropped. Now each non-empty answer is kept in the notes,
   labelled, where Lyle and the driver read it. An add-on request is NOT priced: "2 Freshman bundles please" is a
   customer's sentence, not a cart line, so a person adds it.

   The requested date must be an ISO day: the backend matches it with SQL equality, so "October 25" stored as typed is
   a day that never arrives. A single "Month D" (or "Sat, 10/25") answer becomes YYYY-MM-DD in the year it was asked,
   or the next year when that day had already passed; anything else ("September 25, October 18") is kept in the notes
   and no date is invented.

   Only the old form (SOURCE_B) does this. The website sheet has status, money and tracking columns that are not the
   customer's words, and its notes stay exactly its Order Notes. */
const NO_ANSWER = ['no', 'na', 'n/a', 'none', 'nope', 'no thanks', 'no thank you', 'nobody', 'no one', 'not applicable',
  'nothing', 'n.a.', '-', '\u2014', '(none)', '(n/a)', '(not provided)'];
const ADD_ON_LABEL = 'Add-on packages (not priced)';
const FORM_LABELS = [
  [['referred'], 'Referred by'],
  [['additional', 'add any'], ADD_ON_LABEL],
  [['questions or concerns'], 'Customer asked'],
  [['didn\u2019t place', "didn't place", 'did not place'], 'Why not ordering'],
  [['second preference', '2nd choice', 'second choice'], 'Second choice'],
  [['first preference', '1st choice'], 'First choice']
];
function formLabel(key) {
  if (/^col\d+$/.test(key)) return 'Other answer';
  const hit = FORM_LABELS.find(([needles]) => needles.some((n) => key.indexOf(n) !== -1));
  if (hit) return hit[1];
  const t = key.replace(/\s+/g, ' ').replace(/[:?.\s]+$/, '');
  return t.charAt(0).toUpperCase() + (t.length > 60 ? t.slice(1, 57) + '\u2026' : t.slice(1));
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function formDate(text, askedIso) {
  const s = String(text || '').trim().replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(s);
  let month = null, day = null;
  if (m) {
    const i = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (i === -1 || (m[1].length > 3 && !/^(january|february|march|april|may|june|july|august|september|sept|october|november|december)$/i.test(m[1]))) return null;
    month = i + 1; day = Number(m[2]);
  } else if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s))) {
    month = Number(m[1]); day = Number(m[2]);
  } else return null;
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(String(askedIso || '')) ? String(askedIso) : businessToday();
  const iso = (y) => {
    const d = new Date(Date.UTC(y, month - 1, day));
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : null;
  };
  let y = Number(asked.slice(0, 4));
  let out = iso(y);
  if (!out) return null;
  /* A week of slack: "October 12" asked on the 14th is a late answer about this year, not next October. */
  if (Date.parse(out) < Date.parse(asked) - 7 * 86400000) out = iso(y + 1);
  return out;
}
function formAnswers(out, values, lower, used) {
  const lines = [];
  const askedRaw = Object.entries(values || {}).find(([k]) => String(k).toLowerCase().trim() === 'timestamp');
  const asked = askedRaw ? String(askedRaw[1] || '').slice(0, 10) : null;
  if (out.requested_date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(out.requested_date)) {
    const iso = formDate(out.requested_date, asked);
    if (iso) out.requested_date = iso;
    else {
      const k = Object.keys(lower).find((key) => used.has(key) && String(lower[key]).trim() === out.requested_date);
      if (k) used.delete(k);                               // kept below, labelled, as the customer wrote it
      delete out.requested_date;
    }
  }
  for (const [key, value] of Object.entries(lower)) {
    if (used.has(key)) continue;
    const v = String(value === null || value === undefined ? '' : value).trim();
    if (!v || NO_ANSWER.includes(v.toLowerCase().replace(/[.!]+$/, ''))) continue;
    /* The add-on request is also handed to the import as a check for Lyle (intake-hardening-1): in the notes alone
       it was read only if somebody opened the order, and the wood was never added. */
    if (formLabel(key) === ADD_ON_LABEL) out.addon_request = v;
    lines.push(formLabel(key) + ': ' + v);
  }
  if (lines.length) out.notes = [out.notes, ...lines].filter(Boolean).join(' \u00b7 ');
}

export function mapRow(values, { form = false } = {}) {
  const out = {};
  /* Which columns an order field was read from: the old form's other answers go to the notes. */
  const used = new Set();
  const lower = {};
  /* `lower` drops nothing, `lowerAll` keeps blanks too — the difference between
     "this sheet has no package column" and "this row left it empty" is the
     whole point of the partial-row rule below. */
  const lowerAll = {};
  for (const [k, v] of Object.entries(values || {})) {
    const key = String(k).toLowerCase().trim();
    if (NEVER_MAP.some((n) => key === n || key.indexOf(n) !== -1)) continue;
    lower[key] = v;
    lowerAll[key] = v;
  }

  for (const [field, needles] of FIELD_MAP) {
    /* Needle-major, not column-major: the most specific header wins wherever
       it happens to sit in the sheet. */
    for (const needle of needles) {
      if (out[field] !== undefined) break;
      for (const [key, value] of Object.entries(lower)) {
        if (isBlank(value)) continue;
        if ((NOT_A_FIELD[field] || []).some((n) => key.indexOf(n) !== -1)) continue;
        if (key.indexOf(needle) !== -1) { out[field] = String(value).trim(); used.add(key); break; }
      }
    }
  }

  /* WHERE THE WOOD GOES AND HOW TO GET THERE ARE TWO ANSWERS (LD-2, 2026-09-29).

     The website asks both — "Stack Location" and "Access Notes" — and the
     needle list above fills `placement_access` from whichever it tries first,
     which is Access Notes. A customer who answered both lost the stack
     location: the driver arrived with the gate code and no idea where the wood
     was meant to go. There is one column for this on the order, the Driver
     stop and the fallback packet, so when both are given it carries both,
     each labelled. One answer alone is stored exactly as typed, as before. */
  {
    const answer = (needle) => {
      const key = Object.keys(lower).find((k) => k.indexOf(needle) !== -1);
      return key && !isBlank(lower[key]) ? String(lower[key]).trim() : '';
    };
    const stack = answer('stack location');
    const access = answer('access notes');
    for (const k of Object.keys(lower)) if (k.indexOf('stack location') !== -1 || k.indexOf('access notes') !== -1) used.add(k);
    if (stack && access && stack.toLowerCase() !== access.toLowerCase()) {
      out.placement_access = 'Stack location: ' + stack + ' | Access notes: ' + access;
    }
  }

  /* A ROW THAT DOES NOT SAY WHAT WAS ORDERED CANNOT BE TRUSTED TO SAY HOW.

     The website writes each submission twice: a complete row, and a sparse one
     that repeats the customer and the address but leaves Line Items empty. That
     sparse row still carries a "Stacking" cell, and it says `no` even when the
     customer chose "Stack it neatly" — it is not their answer, it is a default.

     Whichever row reaches HSF first creates the order, so on 2026-08-29 a
     stacked Sophomore arrived marked DUMPED, priced at the stacked rate: the
     service and the money disagreeing on the same order, from one submission.

     So an incomplete row contributes only IDENTITY — who, where, when, and what
     they said. How to deliver it comes from the row that knew what was being
     delivered. Identity is exactly what the sparse row is reliable about, which
     is why it is still worth importing rather than discarding. */
  const packageColumn = Object.keys(lowerAll).find((k) =>
    PACKAGE_NEEDLES.some((n) => k.indexOf(n) !== -1) && !NOT_A_FIELD.package.some((n) => k.indexOf(n) !== -1));
  if (packageColumn && isBlank(lowerAll[packageColumn])) {
    delete out.service;
    delete out.time_window;
  }

  if (form) formAnswers(out, values, lower, used);

  /* Normalise the few values the rest of the system reasons about. */
  if (out.package) {
    const parsed = parseLineItems(out.package);
    if (parsed.length) {
      /* EVERY line, not just the first. HSF sells mixed orders — "1x Junior,
         2x Freshman" is one delivery of three packages — and flattening that to
         a Junior loses two Freshmen and $78 with them. The canonical order
         model has carried `order_items` all along; intake simply never used it. */
      out.items = parsed;
      /* FILL MY SPACE (0082): the website's "Just fill my space" line is written "Custom — Fill
         the space shown on arrival". That wording is the customer's request — fill the space — and
         it becomes the order's marker, so a planning estimate entered later never reads as the
         quantity ordered. Only the custom segment's own words count. */
      const customSeg = String(out.package).split('|').find((seg) => /\bcustom\b/i.test(seg)) || '';
      out.fill_mode = parsed.some((i) => i.package === 'CUSTOM') &&
        /\bfill\s+(?:the|my)\s+space\b/i.test(customSeg) ? 'FILL_SPACE' : null;
      out.package = parsed[0].package;
      if (parsed.length > 1 || parsed[0].quantity > 1) {
        out.line_items_summary = parsed.map((i) => i.quantity + 'x ' + i.package).join(', ');
      }
    } else {
      /* WORDS THAT NAME NO PACKAGE ARE NOT THE PACKAGE (intake-hardening-1, 2026-10-17).
         "Two juniors please" in the package column was stored as the package itself: no price, no lines, no
         NO PACKAGE CHOSEN card (the column was not blank), and the planner sized it as half a Junior. The
         customer's words go to the notes exactly as typed, and the package stays blank, so the order arrives
         with the NO PACKAGE card and Lyle asks (or adds what they wrote). Nothing is guessed from the words. */
      const said = String(out.package).trim();
      delete out.package;
      const carried = 'Package as written: "' + said + '" (not a package name, so nothing was priced).';
      out.notes = out.notes ? out.notes + ' \u00b7 ' + carried : carried;
    }
  }

  /* WHAT THE CUSTOMER WAS SHOWN. The website computes its own subtotal,
     discount and total and writes all three to the sheet. That is the number
     the customer agreed to, and it is worth keeping whether or not it matches
     what HSF's standards independently say. */
  const moneyCol = (needle) => {
    const key = Object.keys(lowerAll).find((k) => k === needle);
    return key ? centsFrom(lowerAll[key]) : null;
  };
  out.source_subtotal_cents = moneyCol('subtotal');
  out.source_discount_cents = moneyCol('discount');
  out.source_total_cents = moneyCol('total');
  /* A custom order is measured on the driveway, but the customer often says how
     much they want. "CUSTOM ORDER - 120 pieces" is a real note from a real
     order, and 120 is worth keeping. */
  if (out.package === 'CUSTOM') {
    const pieces = /(\d{2,4})\s*pieces?/i.exec(String(out.notes || '') + ' ' + String(values['Line Items'] || ''));
    if (pieces) out.custom_pieces = Number(pieces[1]);
  }
  if (out.service) {
    const s = out.service.toLowerCase();
    /* "Stacking: no" means do not stack. The old test only looked for the words
       "dump" or "stack", so a plain "no" matched neither and the order arrived
       with no service at all. */
    if (/\bno\b/.test(s) || s.indexOf('drop') !== -1 || s.indexOf('dump') !== -1) out.service = 'DUMPED';
    else if (s.indexOf('stack') !== -1 || /\byes\b/.test(s)) out.service = 'STACKED';
    else out.service = out.service.toUpperCase();
  }
  if (out.payment_preference) {
    const p = out.payment_preference.toUpperCase();
    const hit = ['CASH', 'VENMO', 'ZELLE', 'CHECK'].find((k) => p.indexOf(k) !== -1);
    out.payment_preference = hit || null;
    if (!out.payment_preference) delete out.payment_preference;
  }
  if (out.time_window) {
    const w = out.time_window.toUpperCase();
    if (w.indexOf('MORN') !== -1) out.time_window = 'MORNING';
    else if (w.indexOf('AFTER') !== -1) out.time_window = 'AFTERNOON';
    else if (w.indexOf('EVEN') !== -1) out.time_window = 'EVENING';
  }
  /* THE PHONE IS TEN DIGITS, OR IT IS SAID (phone-plain-text-1, 2026-11-01). "+1 (678) 5550107" arrives as
     6785550107. A sheet error ("#ERROR! (Formula parse error.)", Anna on 11/1) is never stored as a phone, and
     anything else that is not ten US digits is kept as written; both travel out as `phone_problem` so the
     import raises them for Lyle. See functions/_lib/intake-phone.mjs. */
  if (out.phone !== undefined) {
    const read = readIntakePhone(out.phone);
    if (read.phone) out.phone = read.phone; else delete out.phone;
    if (read.problem) out.phone_problem = read;
  }
  return out;
}

export const onRequestGet = handler(async (context) => {
  /* REACHABLE TO ANYONE, READABLE ONLY WITH THE BRIDGE SECRET (security-2, 2026-11-29). This used to list every
     order source, spreadsheet id included, to anyone. A spreadsheet id is the link to that sheet, and a sheet
     shared "anyone with the link" is then open to whoever asked. An anonymous GET still answers 200 (the Apps
     Script setup check only asks whether HSF is reachable); the sources need the bridge secret. */
  const auth = await bridgeAuthorized(context);
  if (!auth.ok) {
    return ok({ bridge: 'ready', configured: !!(context.env && context.env.HSF_BRIDGE_SECRET),
      note: 'POST raw rows here with the bridge secret. Send the secret to read the sources.' });
  }
  const db = requireDb(context.env);
  const { results = [] } = await db.prepare(
    `SELECT id, label, spreadsheet_id, sheet_name, active, last_poll_at, last_success_at,
            last_row_seen, rows_imported FROM order_sources ORDER BY id`
  ).all();
  return ok({
    bridge: 'ready',
    configured: !!(context.env && context.env.HSF_BRIDGE_SECRET),
    sources: results,
    note: 'POST raw rows here with the bridge secret. Rows are never written back to the sheet.'
  });
});

/* A BATCH THAT FAILS PART-WAY IS RECORDED AS AN ERROR ON ITS SOURCE (order-sync-30min, 2026-10-17).

   The heartbeat below is written before any row is touched, so a batch that throws every minute kept the
   source looking alive: polled a minute ago, and not one order coming across. Now the failure is written to
   order_sources.last_error (plain words, no customer), the next good poll clears it, and a source that keeps
   failing for a few minutes counts as ORDER SYNC IS OFF (order-sync-health.mjs). The bridge still gets its
   500 and keeps its place in the sheet, so the rows are retried, as before. */
export const onRequestPost = handler(async (context) => {
  const heard = { sourceId: null };
  try {
    return await importBatch(context, heard);
  } catch (e) {
    if (heard.sourceId) {
      const db = requireDb(context.env);
      const ts = nowIso();
      await db.prepare(
        `UPDATE order_sources SET last_error = ?, last_error_at = ?, updated_at = ? WHERE id = ?`
      ).bind('Orders from this sheet failed to save: ' + String((e && e.message) || e).slice(0, 200),
        ts, ts, heard.sourceId).run().catch(() => {});
      eventsInBackground(context, db, { after: syncOrderSyncHealth(db) });
    }
    throw e;
  }
});

async function importBatch(context, heard) {
  const db = requireDb(context.env);

  const auth = await bridgeAuthorized(context);
  if (!auth.ok) {
    return unauthorized(auth.reason === 'NOT_CONFIGURED'
      ? 'The intake bridge secret is not configured on this deployment'
      : 'The intake bridge secret is missing or wrong');
  }

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const sourceId = String(body.source_id || '').toUpperCase().trim();
  if (!SOURCE_LABELS[sourceId]) return badRequest('source_id must be SOURCE_A or SOURCE_B');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const ts = nowIso();

  const source = await db.prepare(`SELECT * FROM order_sources WHERE id = ?`).bind(sourceId).first();
  const spreadsheetId = String(body.spreadsheet_id || (source && source.spreadsheet_id) || '').trim();
  const sheetName = String(body.sheet_name || (source && source.sheet_name) || '').trim();

  /* Heard from, whatever happens next. Recorded before any row is processed so
     a crash mid-batch still shows the source as alive. */
  await db.prepare(
    `UPDATE order_sources SET last_poll_at = ?, updated_at = ? WHERE id = ?`
  ).bind(ts, ts, sourceId).run();
  heard.sourceId = sourceId;

  let imported = 0, duplicates = 0, ambiguous = 0, unparseable = 0, highestRow = 0;
  const results = [];
  const newOrderIds = [];

  for (const row of rows) {
    const rowNumber = Number(row && row.row_number);
    if (!Number.isFinite(rowNumber)) { unparseable++; continue; }
    if (rowNumber > highestRow) highestRow = rowNumber;

    /* Already have this exact sheet row? Then this is a retry or a catch-up
       pass, and the correct answer is to do nothing at all. */
    const already = await db.prepare(
      `SELECT id, canonical_order_id FROM raw_order_sources
        WHERE spreadsheet_id = ? AND sheet_name = ? AND row_number = ?`
    ).bind(spreadsheetId, sheetName, rowNumber).first();
    if (already) {
      duplicates++;
      results.push({ row_number: rowNumber, decision: 'ALREADY_HAVE_IT', order_id: already.canonical_order_id });
      continue;
    }

    const mapped = mapRow(row.values, { form: sourceId === 'SOURCE_B' });
    const phoneLine = phoneProblemLine(mapped.phone_problem);
    delete mapped.phone_problem;
    const hasSomething = mapped.customer_name || mapped.phone || mapped.address;

    if (!hasSomething) {
      /* A row we cannot read is still evidence. Store it, flag it, move on —
         never drop it because a column was renamed. */
      await db.prepare(
        `INSERT INTO raw_order_sources
           (id, source_type, source_key, source_timestamp, raw_fingerprint, imported_at,
            raw_payload_json, canonical_order_id, review_flag, review_reason,
            spreadsheet_id, sheet_name, row_number, source_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, ?)`
      ).bind(newId('raw'), 'WEBSITE', sourceId + ':' + rowNumber, row.source_timestamp || ts,
        'unreadable:' + sourceId + ':' + rowNumber, ts,
        JSON.stringify(row.values || {}),
        'Could not read a customer name, phone or address from this row — check the sheet columns.',
        spreadsheetId, sheetName, rowNumber, SOURCE_LABELS[sourceId]).run();
      unparseable++;
      results.push({ row_number: rowNumber, decision: 'STORED_FOR_REVIEW' });
      continue;
    }

    const payload = {
      ...mapped,
      source_type: 'WEBSITE',
      source_key: sourceId + ':' + rowNumber,
      source_timestamp: row.source_timestamp || ts
    };

    /* THE PACKAGES, PRICED BY HSF ITSELF.

       The website sends its own subtotal, discount and total. They are recorded
       as the customer's quote, and they are NOT used as the price: a website
       pricing bug must never be able to write itself into HSF's revenue. The
       amount comes from the active standards, applied to the lines parsed out
       of the order — the same pricer the Operator screens and the approval use.
       Then the two are compared, and a disagreement is raised rather than
       silently resolved in either direction. */
    let normalizedItems = null;
    let itemPricing = null;
    let priceMismatch = null;
    let itemsProblem = null;
    const fillLine = mapped.fill_mode === 'FILL_SPACE';
    if (Array.isArray(mapped.items) && mapped.items.length) {
      try {
        const std = await getActiveStandards(db);
        /* normalizeItems answers { items } or { error } — it validates, it does
           not throw. An unreadable line must not become a priced order. */
        /* A "Just fill my space" line arrives unmeasured and is kept as one (0077). Dropping it
           left the rest of the cart looking like the whole order. A count the customer wrote in
           the notes ("CUSTOM ORDER - 120 pieces", read by mapRow) still sizes that one line. */
        const unmeasured = mapped.items.filter((i) => i.package === 'CUSTOM' && !(Number(i.custom_pieces) > 0));
        if (unmeasured.length === 1 && Number(mapped.custom_pieces) > 0) {
          unmeasured[0].custom_pieces = Number(mapped.custom_pieces);
        }
        const norm = normalizeItems(mapped.items, { unmeasuredCustom: true });
        if (norm.error) throw new Error(norm.error);
        normalizedItems = norm.items;
        /* In the wood of the order's day (wood-type-1): a custom line on a Mexican day is priced on the
           Mexican curve. The website quotes the normal curve, so a custom order on a Mexican day can
           disagree with its website total, and that is said (price mismatch) rather than hidden. */
        itemPricing = priceItems(std, normalizedItems, {
          service: mapped.service, amountOverrideCents: null, atDoorDump: false,
          woodType: (await woodContext(db)).of(payload)
        });
        payload.amount_due_cents = itemPricing.amount_due_cents;
        payload.standards_rev = std.rev;
        if (mapped.source_total_cents !== null && mapped.source_total_cents !== undefined &&
            itemPricing.amount_due_cents !== null &&
            mapped.source_total_cents !== itemPricing.amount_due_cents) {
          priceMismatch = {
            quoted: mapped.source_total_cents,
            canonical: itemPricing.amount_due_cents
          };
        }
      } catch (e) {
        /* An unpriceable order still arrives; it just arrives asking a
           question. Guessing a number here is the one thing that would be
           worse than not having one. */
        normalizedItems = null; itemPricing = null;
        itemsProblem = String((e && e.message) || e);
      }
    }
    if (mapped.source_total_cents !== null && mapped.source_total_cents !== undefined) {
      payload.quoted_amount_cents = mapped.source_total_cents;
      payload.quoted_amount_source = 'WEBSITE_TOTAL';
    }
    delete payload.items;
    delete payload.source_subtotal_cents;
    delete payload.source_discount_cents;
    delete payload.source_total_cents;
    delete payload.line_items_summary;
    delete payload.fill_mode;
    delete payload.addon_request;

    /* WHAT LYLE IS TOLD ABOUT THIS ROW (intake-hardening-1). The old form's add-on question is a customer asking for
       more wood in a sentence; it is never priced, so it is a card until somebody adds the lines. */
    const checks = [];
    if (mapped.addon_request) {
      checks.push('They asked to add more packages: "' + mapped.addon_request + '". Nothing was priced or added: ' +
        'add the package lines on the order if that is what they want.');
    }
    /* A phone that did not come through is the card's whole point when it is the only check, so the card says so. */
    if (phoneLine) checks.push(phoneLine);
    const checkSummary = phoneLine && !mapped.addon_request ? 'phone' : null;

    let verdict;
    try {
      verdict = await importRawOrder(db, payload, { type: 'SYSTEM', id: 'intake-bridge' },
        async ({ orderId, decision }) => {
          if (!orderId || !normalizedItems || !itemPricing) return [];

          /* FILL MY SPACE travels with the lines it describes, and only when they are written. */
          const fillStmt = fillLine
            ? [db.prepare(`UPDATE orders SET fill_mode = 'FILL_SPACE' WHERE id = ?`).bind(orderId)] : [];

          /* A NEW order gets its lines written outright. */
          if (decision === 'NEW') {
            const built = writeItemStatements(db, {
              orderId, items: normalizedItems, actorId: 'intake-bridge',
              standardsRev: itemPricing.standards_rev
            });
            return [...built.statements, amountStatement(db, orderId, itemPricing.amount_due_cents), ...fillStmt];
          }

          /* A DUPLICATE fills the lines in only when there are none.

             The website writes one submission as two rows, and the sparse one
             — which lists no packages at all — often arrives first and creates
             the order. Verified live on 2026-08-29: a real Junior + Sophomore
             came through priced correctly at $404 and with NO item lines,
             because the row that knew there were two packages was a duplicate
             by the time it arrived. The Operator would have shown one package
             and a total that did not match it.

             Writing only into an EMPTY set keeps the rule that matters: a
             replay can never overwrite lines a person has corrected.

             ONLY A DUPLICATE (intake-dup-1, 2026-10-29). An AMBIGUOUS row is attached because it might be a
             second delivery or a correction, which a person decides; its lines are not the order's lines,
             even into an empty set. */
          if (decision !== 'DUPLICATE') return [];
          const existing = await readItems(db, orderId);
          if (existing && existing.length) return [];
          const built = writeItemStatements(db, {
            orderId, items: normalizedItems, actorId: 'intake-bridge',
            standardsRev: itemPricing.standards_rev
          });
          return [...built.statements, amountStatement(db, orderId, itemPricing.amount_due_cents), ...fillStmt];
        }, { items: normalizedItems, checks, checkSummary });
    } catch (e) {
      /* Store the row even when canonicalization fails, so nothing is lost and
         a human can see exactly what arrived. */
      await db.prepare(
        `INSERT INTO raw_order_sources
           (id, source_type, source_key, source_timestamp, raw_fingerprint, imported_at,
            raw_payload_json, canonical_order_id, review_flag, review_reason,
            spreadsheet_id, sheet_name, row_number, source_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, ?)`
      ).bind(newId('raw'), 'WEBSITE', sourceId + ':r' + rowNumber + ':' + Date.now(),
        payload.source_timestamp, 'failed:' + sourceId + ':' + rowNumber, ts,
        JSON.stringify(row.values || {}),
        'Import failed: ' + String(e && e.message || e).slice(0, 200),
        spreadsheetId, sheetName, rowNumber, SOURCE_LABELS[sourceId]).run();
      unparseable++;
      results.push({ row_number: rowNumber, decision: 'STORED_AFTER_FAILURE' });
      continue;
    }

    /* Stamp provenance onto the raw row importRawOrder just wrote.

       AND FLAG WHAT THIS ENDPOINT CANNOT PRICE BY ITSELF. A canonical order
       carries ONE package, so "2x Sophomore" or "1x Junior, 2x Freshman" would
       be stored as a single Sophomore or a single Junior and priced as one —
       an order worth $218 arriving worth $109, with nothing on any screen
       saying so. Rather than deliver the first line and drop the rest, the row
       is flagged so a person finishes it. An under-priced delivery that looks
       correct is far worse than one that asks a question. */
    /* WHAT STILL NEEDS A PERSON.

       Only one thing does now: HSF's own price and the price the customer was
       shown disagreeing. Multi-package orders used to land here too — they were
       flagged because this endpoint could carry only one package — and they no
       longer do, because it carries all of them.

       A mismatch is never resolved automatically. Silently taking the website's
       number would let a pricing bug on the site become HSF revenue; silently
       taking HSF's would re-quote a customer who already agreed to something
       else. Both are worse than asking. */
    const mismatchNote = priceMismatch
      ? ('The website quoted ' + money(priceMismatch.quoted) + ' but HSF\u2019s standards ' +
         'price this order at ' + money(priceMismatch.canonical) + '. The customer agreed ' +
         'to the first number. Nothing has been changed — check which is right.')
      : (itemsProblem
         ? ('The packages on this website order could not be read: ' + itemsProblem +
            ' The order is here, but nobody has priced it yet.')
         : null);
    await db.prepare(
      `UPDATE raw_order_sources
          SET spreadsheet_id = ?, sheet_name = ?, row_number = ?, source_label = ?,
              review_flag = COALESCE(?, review_flag), review_reason = COALESCE(?, review_reason)
        WHERE id = ?`
    ).bind(spreadsheetId, sheetName, rowNumber, SOURCE_LABELS[sourceId],
      mismatchNote ? 1 : null, mismatchNote, verdict.raw_id).run();
    /* The Sources log says it too, beside the raw row, ADDED to whatever reason is already there
       (phone-plain-text-1). */
    if (phoneLine) {
      await db.prepare(
        `UPDATE raw_order_sources
            SET review_flag = 1,
                review_reason = CASE WHEN TRIM(COALESCE(review_reason, '')) = '' THEN ?
                                     ELSE review_reason || ' \u00b7 ' || ? END
          WHERE id = ?`
      ).bind(phoneLine, phoneLine, verdict.raw_id).run();
    }

    if (verdict.decision === 'NEW') imported++;
    else if (verdict.decision === 'AMBIGUOUS') ambiguous++;
    else duplicates++;

    /* A NEW order is measured for distance now, not whenever somebody next opens it (S11). */
    if (verdict.decision === 'NEW') await quoteNewOrder(context.env, db, verdict.order_id, context.request, context);
    if (verdict.decision === 'NEW') newOrderIds.push(verdict.order_id);

    results.push({ row_number: rowNumber, decision: verdict.decision, order_id: verdict.order_id });
  }

  await db.prepare(
    `UPDATE order_sources
        SET last_success_at = ?, last_row_seen = MAX(COALESCE(last_row_seen, 0), ?),
            rows_imported = rows_imported + ?, last_error = NULL, updated_at = ?
      WHERE id = ?`
  ).bind(ts, highestRow, imported, ts, sourceId).run();
  heard.sourceId = null;     // saved: anything that fails after this is not an intake failure

  await audit(db, {
    actorType: 'SYSTEM', actorId: 'intake-bridge', action: 'INTAKE_BRIDGE_POST',
    entityType: 'order_source', entityId: sourceId,
    after: { rows: rows.length, imported, duplicates, ambiguous, unparseable }
  });

  /* The bridge polls on its own clock, every day of the week: the one heartbeat HSF has when
     nobody is driving. New orders and a stalled sync are noticed here (OCP1), after the response.
     The order-sync check runs first, so a good poll closes ORDER SYNC IS OFF straight away, and a poll from
     one feed still raises it when the other has gone quiet (order-sync-30min). */
  eventsInBackground(context, db, { after: syncOrderSyncHealth(db) });
  /* OS1: a new order for a day that was already sent gets its repair worked out now (never
     applied by itself). After the response, one run per date. */
  await repairForNewOrders(context, newOrderIds);
  /* ADDRESSES NOBODY HAS CHECKED YET (address-truth-1): a few open orders per poll, after the response, only when the
     real map is on. Orders from before the check existed, and any the map could not answer at intake, are caught up
     within a few polls without anyone pressing anything. Never part of the import: a failure here loses nothing. */
  if (geocoderFor(context.env, null) && typeof context.waitUntil === 'function') {
    context.waitUntil(checkOpenOrders(context.env, db, { limit: 3, fromDate: businessToday() }).catch(() => null));
  }
  return ok({
    source_id: sourceId, label: SOURCE_LABELS[sourceId],
    received: rows.length, new_orders: imported, duplicates,
    ambiguous, stored_for_review: unparseable,
    results,
    note: 'Nothing was written back to the sheet. Every row received is stored, whatever the outcome.'
  });
}
