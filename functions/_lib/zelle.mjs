/* WE PREFER CASH (cash-first-1, owner 2026-10-27): "We prefer cash. Cash, cash, cash... It's the most important thing."
 *
 * Every customer text that says anything about paying leads with cash, on its own line: CASH_LINE, "We prefer cash, paid
 * to your driver once it's delivered." It says "delivered", never "stacked": a confirmation never says how the wood is
 * loaded (owner 2026-10-12, acknowledgment.mjs FORBIDDEN_ACK_PATTERNS). Zelle is said ONLY where cash cannot work:
 * a customer who was not home, a money follow-up, or when they ask (ZELLE_FALLBACK). It replaces pay-wood-1's
 * Zelle line (the email plus a warning about our phone number), which pushed customers toward Zelle in every
 * confirmation.
 *
 * ZELLE STILL GOES TO THE EMAIL, NEVER THE PHONE (pay-wood-1, owner 2026-10-25). HSF's public number (404) 698-1463 is a
 * VoIP line (Quo) that Chase refuses as a Zelle ID: a payment sent to it shows "pending" and the bank cancels it after
 * 14 days. The one working Zelle ID is the email below (the Driver app's OFFICIAL_ZELLE_EMAIL, decoded from the bank's
 * own QR, HSF_Zelle_QR.jpeg). Wherever Zelle is offered it is this email, and the Operator checks every Zelle a driver
 * reports against Chase.
 *
 * The Driver app keeps its own copy (sop-data.js HSF.ZELLE_EMAIL / HSF.cashLine / HSF.ZELLE_FALLBACK) because it runs
 * offline. Plain ' quotes only (a curly one switches a text to Unicode and long texts fail in Quo). */
export const ZELLE_EMAIL = 'highschool.firewood@gmail.com';

/* "We prefer cash, paid to your driver once it's delivered." `who` is 'me' when the driver himself sends the text. */
export function cashLine({ who = 'your driver' } = {}) {
  return 'We prefer cash, paid to ' + who + ' once it\'s delivered.';
}
export const CASH_LINE = cashLine();
/* WHERE CASH CANNOT WORK (not home, a money follow-up, they asked): cash first, then the one Zelle ID. */
export const ZELLE_FALLBACK = 'We prefer cash. If cash won\'t work, you can Zelle ' + ZELLE_EMAIL + '.';

/* A text with the cash line added as its own line, a blank line either side so it pastes clean. Once only.
   `closing` is the text's final thanks ("Thank you!", "Thanks again for choosing High School Firewood!"): the owner's
   shapes end with the thanks, so the line goes just before it, and the thanks stays the last line. No closing found,
   the line goes last. */
export function withCashLine(text, closing = null) {
  if (typeof text !== 'string' || !text) return text;
  if (/We prefer cash/.test(text)) return text;
  const line = CASH_LINE;
  if (closing && text.endsWith(' ' + closing)) {
    return text.slice(0, text.length - closing.length - 1) + '\n\n' + line + '\n\n' + closing;
  }
  return text + '\n\n' + line;
}

/* How long a reported Zelle may wait for a check against Chase before the card says it may have gone to the phone. */
export const ZELLE_CHECK_HOURS = 24;

/* The Operator's money check card for one Zelle a driver reported (extends VERIFY_PAYMENT; obligations.mjs).
   `name` is the customer's full name, `cents` what the driver saw (null when not seen), `amountCents` what the
   delivery was worth, `hours` since the payment was reported, `greeting` the customer's salutation for the text
   ("Mr. Willingham"), `sender` the sender phrase (sender-identity.mjs senderPhrase, never a hard-coded name). */
export function zelleCheck({ name, cents = null, amountCents = null, hours = 0, greeting = null, sender = null } = {}) {
  const who = String(name || '').trim() || 'a customer';
  const c = cents !== null && cents !== undefined ? Number(cents) : (amountCents !== null && amountCents !== undefined ? Number(amountCents) : null);
  const amt = c !== null && Number.isFinite(c) ? '$' + (c / 100).toFixed(2) : null;
  const late = Number(hours) >= ZELLE_CHECK_HOURS;
  const summary = late
    ? 'Zelle from ' + who + ' not confirmed for a day — it may have gone to the phone number. Ask them to resend to ' + ZELLE_EMAIL
    : 'Confirm Zelle from ' + who + (amt ? ' ' + amt : '') + ' — check Chase (' + ZELLE_EMAIL + ')';
  const detail = late
    ? 'The driver reported Zelle' + (amt ? ' of ' + amt : '') + ' and it is not in Chase yet. Zelle sent to our phone number never arrives (the bank cancels it after 14 days). Copy the text below and send it to them.'
    : 'The driver reported Zelle' + (amt ? ' of ' + amt : '') + '. Look for it in Chase under ' + ZELLE_EMAIL + '. It is not counted as received until you have seen it.';
  const hi = greeting ? 'Hi ' + greeting + ', ' : 'Hi, ';
  /* No "can't receive" sentence (cash-first-1): the customer is told where Zelle goes, plainly, with plain quotes. */
  const text = hi + (sender || 'this is High School Firewood.') + ' Thank you for paying by Zelle' + (amt ? ' (' + amt + ')' : '') +
    '. It has not reached our account yet. Zelle sent to a phone number does not reach us, and the bank cancels it.' +
    '\n\nCould you please resend it to ' + ZELLE_EMAIL + '? It shows as HIGH SCHOOL FIREWOOD LLC.' +
    '\n\nThank you!';
  return { late, summary, detail, text, amount_text: amt };
}
