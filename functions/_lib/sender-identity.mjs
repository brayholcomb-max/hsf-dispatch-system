/* WHO A CUSTOMER TEXT SAYS IT IS FROM (5.0H.67).

   THE PROBLEM THIS FIXES. Every Operator-authored customer message was written
   by one of two people and signed by neither honestly:

     - the 24-hour check-in hard-coded "this is Bray with High School Firewood",
       so when the operator sent it, it introduced him as somebody else;
     - acknowledgments, day-before texts and review replies said "this is High
       School Firewood", which is a company, not the person the customer is
       about to text back.

   A customer replying to a text is replying to a PERSON. Getting that name
   wrong is not a cosmetic defect: it is the difference between "oh, Lyle" and
   "who is this".

   THE INTERNAL IDENTITY IS NOT RENAMED. Auth and audit still attribute writes
   to the real authenticated account — `OPERATOR`, `BRAY`, `ADMIN`. What a
   customer reads is a separate concern, decided here, in one place.

   AND IT IS DECIDED WHEN THE DRAFT IS READ, not when the obligation is created.
   The same unsent check-in must say Lyle when Lyle opens it and Bray when Bray
   does, because either of them might be the one who actually sends it. A draft
   persisted with a name in it would eventually be handed to the wrong person.

   OWNER RULE 2026-11-10 (today-truth-1): EVERY CUSTOMER TEXT THE OPERATOR APP DRAFTS SIGNS AS BRAY, whoever is signed in.
   The OPERATOR identity (Lyle) now reads "Bray" to a customer too, so senderPhrase is the Bray sentence for OPERATOR and
   BRAY alike. What did NOT change: FULL_NAMES / displayName (the app still shows Lyle Ashcroft as who is signed in), audit
   attribution (writes are still OPERATOR / BRAY / ADMIN), ADMIN's company fallback (no person), and driver-authored texts.
   Everything still goes through senderPhrase; no template carries a literal name. (This supersedes "Lyle signs as Lyle"
   from 5.0H.67 and the 10/30 sender-identity memory; the 11/8 "confirmations sign as Bray" rule is now the whole rule.)

   THIS DOES NOT TOUCH DRIVER MESSAGES. When Conrad texts a customer his ETA,
   that is Conrad writing to them. An Operator template must never sign a
   driver's message with an Operator's name. */

/* The one mapping. Authenticated identity → the name a customer reads. */
const NAMES = {
  OPERATOR: 'Bray',   // owner rule 2026-11-10: Lyle (the operator, the day-to-day Operator) sends as Bray
  BRAY: 'Bray'        // the owner
};

/* THE SAME HUMAN, SPELLED OUT (5.0H.71).
 *
 * The app showed "Harlan Ashcroft" beside the OPERATOR identity in five places
 * while this file signed that identity's customer texts as Lyle — one identity
 * naming two different people, in a product whose whole point is that a
 * customer replying to a text is replying to a person.
 *
 * Exported so the display name and the sender name cannot drift apart again:
 * a test walks both. */
export const FULL_NAMES = {
  OPERATOR: 'Lyle Ashcroft',
  BRAY: 'Bray Holcomb'
};

/* Who the Operator app says is signed in. Since 2026-11-10 this is NOT the name a customer reads for OPERATOR
   (customerFacingSenderName: every customer text signs as Bray); it is still the person, for the app and the audit. */
export function displayName(actorOrIdentity) {
  const identity = typeof actorOrIdentity === 'string'
    ? actorOrIdentity
    : (actorOrIdentity && actorOrIdentity.identity) || '';
  return FULL_NAMES[String(identity).toUpperCase()] || null;
}

/* ADMIN is the emergency secret, not a person. Nobody is signed in as anybody,
   so no name is invented. */
export function customerFacingSenderName(actorOrIdentity) {
  const identity = typeof actorOrIdentity === 'string'
    ? actorOrIdentity
    : (actorOrIdentity && actorOrIdentity.identity) || '';
  return NAMES[String(identity).toUpperCase()] || null;
}

/* THE SENTENCE ITSELF, so no template has to decide what to do when there is no
   name. With a person: "this is Lyle with High School Firewood." Without one,
   the truthful fallback is the company — never a guessed person. */
export function senderPhrase(actorOrIdentity) {
  const name = customerFacingSenderName(actorOrIdentity);
  return name ? 'this is ' + name + ' with High School Firewood.'
              : 'this is High School Firewood.';
}

/* For copy that needs the name mid-sentence ("just let me know" vs "let us
   know"), and for tests that assert on the pronoun rather than the name. */
export function senderIsAPerson(actorOrIdentity) {
  return customerFacingSenderName(actorOrIdentity) !== null;
}

/* Every identity a customer-facing template may be rendered for. Exported so a
   test can walk it rather than repeating the list. */
export const CUSTOMER_FACING_IDENTITIES = ['OPERATOR', 'BRAY', 'ADMIN', ''];
