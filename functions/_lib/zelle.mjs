/* ZELLE GOES TO THE EMAIL, NEVER THE PHONE (pay-wood-1, owner 2026-10-25).
 *
 * Customers sent Zelle to HSF's public number (404) 698-1463. That number is a VoIP line (Quo), and Chase refuses it
 * as a Zelle ID: the payment shows "pending" and the bank cancels it after 14 days, so the customer thinks they paid
 * and HSF never sees the money. The one working Zelle ID is the email below (the Driver app's OFFICIAL_ZELLE_EMAIL,
 * decoded from the bank's own QR, HSF_Zelle_QR.jpeg). Every customer text that carries payment information carries
 * ZELLE_LINE on its own line, and the Operator checks every Zelle a driver reports against Chase.
 *
 * The Driver app keeps its own copy (sop-data.js HSF.ZELLE_EMAIL / HSF.ZELLE_LINE) because it runs offline. */
export const ZELLE_EMAIL = 'highschool.firewood@gmail.com';
export const ZELLE_LINE = 'Zelle: ' + ZELLE_EMAIL + ' (our phone number can’t receive Zelle)';

/* A text with the Zelle line added as its own line, a blank line either side so it pastes clean. Once only.
   `closing` is the text's final thanks ("Thank you!", "Thanks again for choosing High School Firewood!"): the owner's
   shapes end with the thanks, so the line goes just before it, and the thanks stays the last line. No closing found,
   the line goes last. */
export function withZelleLine(text, closing = null) {
  if (typeof text !== 'string' || !text) return text;
  if (text.indexOf(ZELLE_EMAIL) !== -1) return text;
  if (closing && text.endsWith(' ' + closing)) {
    return text.slice(0, text.length - closing.length - 1) + '\n\n' + ZELLE_LINE + '\n\n' + closing;
  }
  return text + '\n\n' + ZELLE_LINE;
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
  const text = hi + (sender || 'this is High School Firewood.') + ' Thank you for paying by Zelle' + (amt ? ' (' + amt + ')' : '') +
    '. It has not reached our account yet. Our phone number can’t receive Zelle, so a payment sent to it stays pending and is cancelled by the bank.' +
    '\n\nCould you please resend it to ' + ZELLE_EMAIL + '? It shows as HIGH SCHOOL FIREWOOD LLC.' +
    '\n\nThank you!';
  return { late, summary, detail, text, amount_text: amt };
}
