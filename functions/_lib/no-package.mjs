/* AN ORDER THAT CAME THROUGH WITHOUT A PACKAGE IS NOT A NORMAL ORDER (intake-no-package-1, 2026-10-12).

   THE REAL CASE. A website order arrived on 2026-10-12 with a date, a time window, a stacking note, a
   payment preference and no package at all. The website writes every submission as TWO rows: a complete
   one (Line Items, Subtotal, Total, Has Custom) and a sparse "edge" one that repeats the customer and the
   address and never carries a package. Usually the two collapse into one delivery and the complete row
   fills the lines in. This time only the sparse row ever arrived, so HSF held an order with package,
   service and amount all null, and the only thing it said about it was "Acknowledge Raymond" with a
   thank-you text that praised an order nobody could name.

   WHAT THIS FILE DECIDES, ONCE:
     - what "no package" means (the order's package projection is blank; a Fill My Space order has a
       CUSTOM line, so it HAS one);
     - the words every screen uses for it;
     - the one text Lyle sends to find out what the customer wants, in the canonical salutation;
     - a SUGGESTION, never a setting: if the customer's own note talks about filling bins or a space, the
       card may say Fill My Space is probably what they mean. HSF never sets it. Fixing the order is the
       existing order edit (a package line, or the custom line), and the card clears itself when it is done.

   No money, no package and no date is ever invented here. */

import { customerSalutation, obviousTitleFor, properFirstName, withoutEmDash } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const NO_PACKAGE_WORDS = 'NO PACKAGE CHOSEN';

/* A website order is written twice, a second apart, and the complete twin usually lands in the same
   bridge pass. An order younger than this has not been given the chance to be completed, so it does
   not raise a card (or a notification) for what is almost always a normal order mid-import. */
export const NO_PACKAGE_SETTLE_MINUTES = 5;

/* Statuses where a package still matters. A completed or canceled order is history. */
export const NO_PACKAGE_OPEN_STATUSES = ['NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED'];

/* The package projection (orders.package) is written only by the item write path, which sets it to the
   single package, 'MIXED', or 'CUSTOM'. Blank therefore means no item line exists. */
export function hasNoPackage(order) {
  /* A row that was never asked for its package column (a partial SELECT, a bare fixture) says nothing;
     only a loaded blank or null means "no package". A guard that fires on a missing column would block
     every thank-you in the app the day somebody trims a query. */
  if (!order || !Object.prototype.hasOwnProperty.call(order, 'package')) return false;
  return !String(order.package == null ? '' : order.package).trim();
}

/* WORDS THAT MEAN "FILL IT UP" in the customer's own note. A hint for a person, never a setting. */
const FILL_HINT = /\b(fill(?:ed|ing)?|bins?|racks?|spaces?)\b/i;
export function fillHint(order) {
  const said = [order && order.notes, order && order.placement_access]
    .filter(Boolean).join(' ');
  return FILL_HINT.test(said);
}

/* he / she / they, from the title HSF holds or an OBVIOUS first name; otherwise "they". */
function pronounFor(order) {
  const sal = customerSalutation(order && order.customer_name, { title: order && order.title });
  const first = properFirstName(order && order.customer_name);
  const title = (sal && sal.title) || (first ? obviousTitleFor(first) : null);
  if (title === 'Mr.') return { who: 'he', verb: 'wants' };
  if (title === 'Mrs.' || title === 'Ms.' || title === 'Miss') return { who: 'she', verb: 'wants' };
  return { who: 'they', verb: 'want' };
}

/* The card's one line: "Raymond's order has no package. Ask what he wants." */
export function noPackageSummary(order) {
  const first = properFirstName(order && order.customer_name);
  const p = pronounFor(order);
  return (first ? first + '’s order' : 'This order') + ' has no package. Ask what ' + p.who + ' ' + p.verb + '.';
}

/* Why it matters and what to do, in the card's detail line. */
/* WHAT THEY WROTE IN THE PACKAGE BOX, when it named no package (intake-hardening-1: "Two juniors please" is kept in
   the notes as 'Package as written: "..."' instead of being stored as the package). Null otherwise. */
export function packageAsWritten(order) {
  const m = /Package as written: "([^"]*)"/.exec(String((order && order.notes) || ''));
  return m && m[1].trim() ? m[1].trim() : null;
}

export function noPackageDetail(order) {
  const hint = fillHint(order);
  const wrote = packageAsWritten(order);
  if (wrote) {
    return 'They wrote "' + wrote + '" where the package goes, which is not a package name, so nothing was priced. ' +
      'If that is clear, open the order and add those lines; if not, ask. This card clears itself.';
  }
  return (hint
    ? 'Their note mentions filling a space, so Fill My Space may be what they want. Ask first: nothing has been set. '
    : 'It came through with no package, so it has no price and cannot be planned. ') +
    'Once you know, open the order and add the package or the custom line. This card clears itself.';
}

/* THE READY TEXT. Canonical salutation (Mr. + last name, or the first name when that is all HSF has);
   the "this is <name> with High School Firewood." line comes from the person signed in; no em dash; and it never
   says "stacked". It asks, it does not assume: the Fill My Space line is the same two choices either way,
   with the customer's own hint put first when their note suggests it. Null when the customer cannot be
   addressed or has no number to text. */
/* THE QUESTION, ONE COPY: the ready text and the follow-up (the waiting box) ask the same thing in the same words. */
export function noPackageQuestion(order) {
  return fillHint(order)
    ? 'It sounds like you may want us to fill your space (we price it by what fits). Is that right, or would you rather have a specific size like a Junior?'
    : 'Would you like us to fill your space (we price it by what fits) or a specific size like a Junior?';
}

export function noPackageText(order, actor = null) {
  const sal = customerSalutation(order && order.customer_name, { title: order && order.title });
  if (!sal.ok) return null;
  const ask = noPackageQuestion(order);
  return withoutEmDash('Hi ' + sal.salutation + ', ' + senderPhrase(actor) + ' Thank you so much for your order! ' +
    'It came through without a package selected. ' + ask + ' Thanks again!');
}
