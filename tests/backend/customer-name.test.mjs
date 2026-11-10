/* NAME TRUTH, AND THE WINDOW ACTUALLY SENT (FIELD RELIABILITY SPRINT 1; owner rule 2026-10-06).
 *
 * OWNER RULE 2026-10-06 (customer-messaging-1) replaces the rule below for every Operator draft:
 * Mr./Ms. + surname when the title is recorded (or typed), "Mr. Dave" for a known title with only a
 * first name, the first name when no title is known, and CUSTOMER NAME REQUIRED for a surname alone
 * or nothing. No "Mr." default. The Driver app's copy (sop-data.js) is unchanged in this slice.
 *
 * THE OWNER RULE (2026-09-25). Every customer-facing HSF contact addresses the customer as
 * "Mr. " + last name. Never the first name, and never an invented last name: a single-word or
 * blank name is CUSTOMER LAST NAME NEEDED, and the Operator is told so instead of being handed a
 * draft. This suite holds:
 *
 *   1. the one helper, against a table of real-shaped names;
 *   2. the Driver app's browser copy of it (sop-data.js), against the same table, so the two
 *      cannot drift;
 *   3. EVERY customer template: "Mr. <Last>", no first-name greeting, no em dash, and null (no
 *      draft) when the last name is missing;
 *   4. the Driver texts' neutral fallback when the last name is missing (never blocked mid-route);
 *   5. the parser that reads the window out of the text actually sent.
 *
 * No server: these are the templates and the helpers themselves.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), noZ(a) === noZ(b), { expected: b });

const { customerSalutation, properFirstName, LAST_NAME_NEEDED, LAST_NAME_NEEDED_WORDS, EM_DASH } =
  await import('../../functions/_lib/customer-name.mjs');
const { dayBeforeRouteText, dayBeforeUpdateText } = await import('../../functions/_lib/day-before.mjs');
const { customerUpdateDraft } = await import('../../functions/_lib/promise-risk.mjs');
const { followUpText: dayAfterText } = await import('../../functions/_lib/customer-follow-up.mjs');
const { acknowledgmentVariants, acknowledgmentText } = await import('../../functions/_lib/acknowledgment.mjs');
const { thankYouText, serviceFollowUpText } = await import('../../functions/_lib/review-match.mjs');
const { dayBeforeText } = await import('../../functions/_lib/comms.mjs');
const { customerFeeText } = await import('../../functions/_lib/long-distance.mjs');
const { draftFor: reorderDraft, followUpDraftFor: reorderFollowUp } = await import('../../functions/_lib/repeat-revenue.mjs');
const { parseSentWindow, sentWindowToStore } = await import('../../functions/_lib/sent-window.mjs');

/* THE SENT-WINDOW TABLE (FR1 review). What the reader must store for real-shaped texts.
   [text, want] where want is 'start-end' in minutes, 'none', or 'ambiguous'. Run through the
   server parser (section 5) and the Operator sheet's preview (section 6). */
const WINDOWS = [
  /* the review's defects: numbers and words that are not the window */
  ['Unit 12 - 8 AM to 2 PM', '480-840'],
  ['Apt 4 - 8 AM to 2 PM', '480-840'],
  ['We will be there this afternoon until 4 PM.', 'none'],
  ['Unit 12 - 8 AM', 'none'],
  /* the good ones */
  ['between 9:30 AM and 3:30 PM', '570-930'],
  ['8 AM-2 PM', '480-840'],
  ['8-2 PM', '480-840'],
  ['noon to 4 PM', '720-960'],
  ['11 to 1 PM', '660-780'],
  ['12 AM to 2 AM', '0-120'],
  ['12-2 PM', '720-840'],
  ['8 a.m. to 2 p.m.', '480-840'],
  ['12 noon - 3 pm', '720-900'],
  ['Questions? Call 770-555-1234. We expect to arrive between 8:00 AM and 2:00 PM.', '480-840'],
  ['Your delivery 9-27 between 8:00 AM and 2:00 PM', '480-840'],
  ['arriving 8:00AM-2:00PM', '480-840'],
  /* several candidates: "between"/"from" is the promise; two real promises are Lyle's call */
  ['We expect to arrive between 8 AM and 2 PM. If 10-11 AM works better, let me know.', '480-840'],
  ['We arrive 8 AM to 2 PM; or 1 PM to 4 PM if that is easier.', 'ambiguous'],
  ['between 8:00 AM and 2:00 PM, or between 1:00 PM and 4:00 PM', 'ambiguous']
];
const normWindow = (w) => w === null ? 'none' : (w.ambiguous ? 'ambiguous' : w.start + '-' + w.end);

/* The table (owner rule 2026-10-06, customer-messaging-1). [name, no title recorded, recorded Mr.,
   recorded Ms.]; `null` means CUSTOMER NAME REQUIRED. The old table asserted "Mr." + surname for every
   name with no title (the historical default the owner removed) and "Miss Nancy" for a first name;
   both are gone. Surname parsing (particles, suffixes, households, commas) is unchanged and is still
   exercised by the recorded-title columns. */
const NAMES = [
  ['Nico Du Pienaar', 'Nico', 'Mr. Du Pienaar', 'Ms. Du Pienaar'],
  ['Gil Amellingham', 'Gil', 'Mr. Amellingham', 'Ms. Amellingham'],
  ['Casey Callingham', 'Casey', 'Mr. Callingham', 'Ms. Callingham'],
  /* A first name only: the first name, and with a KNOWN title "Mr. Cassius" (owner 10/5, 10/6). */
  ['Cassius', 'Cassius', 'Mr. Cassius', 'Ms. Cassius'],
  ['J.', null, null, null],
  ['', null, null, null],
  ['   ', null, null, null],
  [null, null, null, null],
  ["Mary-Jo O'Neil", 'Mary-Jo', "Mr. O'Neil", "Ms. O'Neil"],
  ['Lyle Smith Jr.', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  ['Lyle Smith, Jr.', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  ['Robert Jones III', 'Mr. Jones', 'Mr. Jones', 'Ms. Jones'],
  ['Pieter van der Benning', 'Pieter', 'Mr. van der Benning', 'Ms. van der Benning'],
  ['Luis de la Cruz', 'Mr. de la Cruz', 'Mr. de la Cruz', 'Ms. de la Cruz'],
  ['Lyle St. James', 'Mr. St. James', 'Mr. St. James', 'Ms. St. James'],
  ['Ana Garcia-Lopez', 'Ana', 'Mr. Garcia-Lopez', 'Ms. Garcia-Lopez'],
  ['  Mark    Webb  ', 'Mr. Webb', 'Mr. Webb', 'Ms. Webb'],
  ['mark webb', 'Mr. Webb', 'Mr. Webb', 'Ms. Webb'],
  ['NICO DU PIENAAR', 'Nico', 'Mr. Du Pienaar', 'Ms. Du Pienaar'],
  ['Robert (Bob) Smith', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  ['Smith, Lyle', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  /* An initial is not a surname: the first name, with a known title "Mr. Lyle". */
  ['Lyle S.', 'Lyle', 'Mr. Lyle', 'Ms. Lyle'],
  ['Van Morrison', 'Van', 'Mr. Morrison', 'Ms. Morrison'],
  /* A title typed into the name is a title somebody chose; a RECORDED one outranks it. */
  ['Mr. Lyle Webb', 'Mr. Webb', 'Mr. Webb', 'Ms. Webb'],
  ['Mrs. Ann Webb', 'Ms. Webb', 'Mr. Webb', 'Ms. Webb'],
  ['Lyle and Mary Smith', 'Lyle', 'Mr. Smith', 'Ms. Smith'],
  ['Mark Webb 2', 'Mr. Webb', 'Mr. Webb', 'Ms. Webb'],
  ['Cassius 2', 'Cassius', 'Mr. Cassius', 'Ms. Cassius'],
  /* OBVIOUS GUESSES (owner FINAL 2026-10-12, superseding the 2026-10-09 "never infer"): with no recorded title a first name on
     the curated lists earns Mr./Ms. + the surname; an unisex or unlisted name is the first name. A RECORDED title always wins. */
  ['Nancy Ellison', 'Ms. Ellison', 'Mr. Ellison', 'Ms. Ellison'],
  ['Ava Brooks', 'Ms. Brooks', 'Mr. Brooks', 'Ms. Brooks'],
  ['Mason Hill', 'Mr. Hill', 'Mr. Hill', 'Ms. Hill'],
  ['Jordan Lee', 'Jordan', 'Mr. Lee', 'Ms. Lee'],
  ['Taylor Brooks', 'Taylor', 'Mr. Brooks', 'Ms. Brooks'],
  ['Casey Jones', 'Casey', 'Mr. Jones', 'Ms. Jones'],
  ['Riley Foster', 'Riley', 'Mr. Foster', 'Ms. Foster'],
  ['Quinn Foster', 'Quinn', 'Mr. Foster', 'Ms. Foster'],
  ['JP Smith', 'JP', 'Mr. Smith', 'Ms. Smith'],
  ['Pat Unknown', 'Pat', 'Mr. Pat', 'Ms. Pat'],
  ['Mr. Smith', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  /* Legacy Mrs./Miss read Ms.; Dr. is not a Mr./Ms. title, so "Dr. Lee" alone is a surname with
     no known title: CUSTOMER NAME REQUIRED. */
  ['Mrs. Johnson', 'Ms. Johnson', 'Mr. Johnson', 'Ms. Johnson'],
  ['Dr. Lee', null, 'Mr. Lee', 'Ms. Lee'],
  ['mr smith', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  ['Mr. Du Pienaar', 'Mr. Du Pienaar', 'Mr. Du Pienaar', 'Ms. Du Pienaar'],
  ['Mr. Smith, Jr.', 'Mr. Smith', 'Mr. Smith', 'Ms. Smith'],
  ['Mr. S.', null, null, null],
  ['Mr.', null, null, null],
  /* A household name is a surname with no first name: only a recorded title makes it usable. */
  ['The Smith Family', null, 'Mr. Smith', 'Ms. Smith'],
  ['Smith Family', null, 'Mr. Smith', 'Ms. Smith'],
  ['Smith Household', null, 'Mr. Smith', 'Ms. Smith'],
  ['The Smith Residence', null, 'Mr. Smith', 'Ms. Smith'],
  ['the smith family', null, 'Mr. Smith', 'Ms. Smith'],
  ['The Lyle Smith Family', 'Lyle', 'Mr. Smith', 'Ms. Smith'],
  ['Family', null, null, null],
  ['The Smiths', null, null, null],
  /* Placeholder surnames are no surname (owner rule 2026-10-06). */
  ['Nancy Unknown', 'Nancy', 'Mr. Nancy', 'Ms. Nancy'],
  ['Nancy N/A', 'Nancy', 'Mr. Nancy', 'Ms. Nancy'],
  ['Nancy TBD', 'Nancy', 'Mr. Nancy', 'Ms. Nancy'],
  ['Unknown', null, null, null]
];

console.log('\n== 1. the helper: Mr./Ms. + surname when the title is known, else the first name (owner rule 2026-10-06) ==');
for (const [name, none, mr, ms] of NAMES) {
  for (const [title, want] of [[null, none], ['Mr.', mr], ['Ms.', ms]]) {
    const a = customerSalutation(name, { title });
    eq(JSON.stringify(name) + ' + ' + JSON.stringify(title) + ' -> ' + JSON.stringify(want), a.salutation, want);
    if (want === null && title === null) {
      eq('  ' + JSON.stringify(name) + ' says why', a.reason, LAST_NAME_NEEDED);
      eq('  and in the Operator\'s words', a.words, 'CUSTOMER NAME REQUIRED');
    }
  }
}
eq('a recorded legacy Mrs. reads Ms.', customerSalutation('Ann Webb', { title: 'Mrs' }).salutation, 'Ms. Webb');
eq('  a recorded Dr. is not a Mr./Ms. title: first name', customerSalutation('Jordan Webb', { title: 'dr.' }).salutation, 'Jordan');
eq('  a title field with junk in it is ignored, not echoed', customerSalutation('Jordan Webb', { title: 'Sir Lord' }).salutation, 'Jordan');
eq('  a known title with only a first name: "Mr. Cassius"', customerSalutation('Cassius', { title: 'Mr.' }).salutation, 'Mr. Cassius');
eq('  Ms./Mrs./Miss with no last name: "Ms. Nancy"', customerSalutation('Nancy', { title: 'Ms.' }).salutation, 'Ms. Nancy');
eq('  and says it is a first name only', customerSalutation('Nancy', { title: 'Mrs.' }).firstNameOnly, true);
eq('a recorded title outranks a typed one', customerSalutation('Mr. Johnson', { title: 'Mrs.' }).salutation, 'Ms. Johnson');
eq('no "Mr." default: an AMBIGUOUS first name with no title greets by first name', customerSalutation('Jordan Webb').salutation, 'Jordan');
eq('  and an OBVIOUS first name earns Mr. + the surname (owner 2026-10-12)', customerSalutation('Mark Webb').salutation, 'Mr. Webb');
eq('  an obviously female one earns Ms.', customerSalutation('Nancy Brooks').salutation, 'Ms. Brooks');
eq('  the answer says the title was inferred', JSON.stringify([customerSalutation('Mark Webb').inferred, customerSalutation('Jordan Webb').inferred, customerSalutation('Mark Webb', { title: 'Mr.' }).inferred]),
   '[true,false,false]');
eq('  a recorded title beats the name list', customerSalutation('Martha Rimm', { title: 'Mr.' }).salutation, 'Mr. Rimm');
eq('  a first name with no surname is never given a title', customerSalutation('Silas').salutation, 'Silas');
eq('  a couple is not one man or one woman', customerSalutation('Lyle and Mary Smith').salutation, 'Lyle');
eq('  initials stay initials', customerSalutation('JP Smith').salutation, 'JP');
eq('  Silas McFarrow is Mr. McFarrow and Martha Rimm is Ms. Rimm (the owner\u2019s examples)',
   JSON.stringify([customerSalutation('Silas McFarrow').salutation, customerSalutation('Martha Rimm').salutation]), '["Mr. McFarrow","Ms. Rimm"]');

console.log('\n== 2. the Driver app\'s copy (sop-data.js) is NOT changed by customer-messaging-1 ==');
const ctx = { console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const HSF = ctx.HSF;
ok('sop-data.js exports customerSalutation', typeof HSF.customerSalutation === 'function');
/* Driver 4.20.0 / v52 is untouched (owner rule 2026-10-06 is Operator-side in this slice; a Driver
   release is a separate decision). Where a Mr. title is RECORDED and a surname is known, the two
   copies still agree name for name; the Driver copy's own "Mr." default and flag words are its
   unchanged 4.20.0 behaviour and are listed as an owner question in the slice report. */
for (const [name, , mr] of NAMES) {
  const server = customerSalutation(name, { title: 'Mr.' });
  if (!server.ok || server.kind !== 'TITLE_SURNAME' || /^\s*(mr|mrs|ms|miss|dr)\b/i.test(String(name || ''))) continue;
  eq('  browser ' + JSON.stringify(name) + ' with Mr. recorded', HSF.customerSalutation(name, 'Mr.').salutation, mr);
}
/* OWNER 2026-10-12: the Driver copy (4.20.7) carries the SAME two obvious-name lists and the same answer for a name with no recorded title. */
{
  const N2 = await import('../../customer-greeting.mjs');
  eq('  the Driver copy has the same male name list', HSF.OBVIOUS_MALE_NAMES.split(' ').filter(Boolean).sort().join(','), N2.OBVIOUS_MALE_NAMES.slice().sort().join(','));
  eq('  and the same female name list', HSF.OBVIOUS_FEMALE_NAMES.split(' ').filter(Boolean).sort().join(','), N2.OBVIOUS_FEMALE_NAMES.slice().sort().join(','));
  for (const n of ['Silas McFarrow', 'Martha Rimm', 'Pat Smith', 'Jordan Hale', 'Dave Smith', 'JP Morgan', 'Lyle and Mary Smith', 'Nancy', 'Luis de la Cruz']) {
    const d = HSF.customerSalutation(n, null), sv = customerSalutation(n);
    eq('  no recorded title, ' + JSON.stringify(n) + ': Driver and server agree', d.salutation, sv.salutation);
  }
}
eq('  the Driver copy keeps its own 4.20.0 flag words', HSF.LAST_NAME_NEEDED_WORDS, 'CUSTOMER LAST NAME NEEDED');

/* What every drafted customer text must look like. */
const FIRST_NAME_GREETING = /\b(Hi|Hey|Hello|Thank you|Thanks|morning|afternoon|evening),? (Nico|Mark|Pat)\b/;
function checkText(label, text, want = 'Mr. Du Pienaar') {
  ok(label + ': drafted', typeof text === 'string' && text.length > 0, text);
  if (typeof text !== 'string') return;
  ok(label + ': addresses ' + want, text.indexOf(want) !== -1, text.slice(0, 80));
  if (/^Mr\.|^Ms\./.test(want)) ok(label + ': no first-name greeting', !FIRST_NAME_GREETING.test(text), text.slice(0, 80));
  ok(label + ': no em dash', !EM_DASH.test(text), text);
}

console.log('\n== 3. every customer template, for "Nico Du Pienaar" (Mr. recorded), with no title, and for "J." ==');
const NICO = 'Nico Du Pienaar';
const order = { id: 'o1', customer_name: NICO, title: 'Mr.' };
const nicoNoTitle = { id: 'o3', customer_name: NICO, title: null };
const cassius = { id: 'o2', customer_name: 'J.' };
const route = { driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 480, rangeEnd: 840, actor: 'BRAY' };

checkText('day-before', dayBeforeRouteText({ customerName: NICO, customerTitle: 'Mr.', ...route }));
checkText('day-before, no title recorded: the first name', dayBeforeRouteText({ customerName: NICO, ...route }), 'Hi Nico,');
eq('day-before, no usable name: no draft', dayBeforeRouteText({ customerName: 'J.', ...route }), null);
checkText('day-before update', dayBeforeUpdateText({ customerName: NICO, customerTitle: 'Mr.', ...route }));
eq('day-before update, no usable name: no draft', dayBeforeUpdateText({ customerName: 'J.', ...route }), null);

const late = customerUpdateDraft({ customerName: NICO, customerTitle: 'Mr.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
checkText('running late', late.text);
const lateCassius = customerUpdateDraft({ customerName: 'J.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
eq('running late, no usable name: no draft', lateCassius.text, null);
eq('  and the reason is NAME_REQUIRED', lateCassius.reason, 'NAME_REQUIRED');
eq('  in the Operator\'s words', lateCassius.blocked_reason, 'CUSTOMER NAME REQUIRED');

const dayAfter = { deliveredDate: '2026-10-03', today: '2026-10-04', actor: 'BRAY' };
checkText('day-after check-in', dayAfterText({ order, driverFirstName: 'Lowell', ...dayAfter }));
checkText('day-after check-in, no title recorded', dayAfterText({ order: nicoNoTitle, ...dayAfter }), 'Hi Nico,');
eq('day-after check-in, no usable name: no draft', dayAfterText({ order: cassius, driverFirstName: 'Lowell', ...dayAfter }), null);

for (const v of acknowledgmentVariants(order, 'OPERATOR')) checkText('ACK ' + v.id, v.text);
eq('ACK, no usable name: no variants', acknowledgmentVariants(cassius, 'OPERATOR').length, 0);
eq('ACK, no usable name: no text', acknowledgmentText(cassius, { actor: 'OPERATOR' }), null);

/* The review request (review-request.mjs) is one finished text with no greeting, so it needs no name and has nothing to
   check here; the old permission ask and link texts, which greeted by name, are gone. */

checkText('reviewer thank-you', thankYouText(NICO, 'BRAY', 'Mr.'));
eq('reviewer thank-you, no usable name: no draft', thankYouText('J.', 'BRAY'), null);
checkText('service recovery', serviceFollowUpText(NICO, 'BRAY', 'Mr.'));
eq('service recovery, no usable name: no draft', serviceFollowUpText('J.', 'BRAY'), null);
checkText('old comms day-before', dayBeforeText(order));
eq('old comms day-before, no usable name: no draft', dayBeforeText(cassius), null);

console.log('\n== 3b. the sender is who is signed in, never hard-coded ==');
{
  const lyle = dayBeforeRouteText({ customerName: NICO, customerTitle: 'Mr.', ...route, actor: 'OPERATOR' });
  const bray = dayBeforeRouteText({ customerName: NICO, customerTitle: 'Mr.', ...route, actor: 'BRAY' });
  /* owner 2026-11-10 (today-truth-1): every customer text signs as Bray, whoever is signed in. */
  ok('Lyle\'s draft signs as Bray (owner 11/10)', /this is Bray with High School Firewood\./.test(lyle) && !/Lyle/.test(lyle), lyle);
  ok('Bray signs as Bray', /this is Bray with High School Firewood\./.test(bray) && !/Lyle/.test(bray), bray);
  const nobody = dayBeforeRouteText({ customerName: NICO, customerTitle: 'Mr.', ...route, actor: 'ADMIN' });
  ok('with no person signed in it is the company, and names nobody', /this is High School Firewood\./.test(nobody) &&
     !/Lyle|Bray/.test(nobody), nobody);
}

console.log('\n== 3c. the day-before text is Lyle\'s style (owner 2026-10-16) ==');
eq('word for word, with Lowell, tomorrow, 8 to 2, from Bray',
  dayBeforeRouteText({ customerName: 'Mark Webb', customerTitle: 'Mr.', ...route, what: 'Junior', totalCents: 29500 }),
  "Hi Mr. Webb, this is Bray with High School Firewood. We're looking forward to delivering your Junior " +
  "tomorrow, for a total of $295. Lowell will be your driver, arriving between 8:00 AM and 2:00 PM, and he'll " +
  "text you an updated arrival time when he leaves with your order. This could change, and we'll " +
  "let you know if it does. Thank you!");

console.log('\n== 3e. names typed in one case are capitalised in EVERY template (owner 2026-10-08: "Mr. dave", "Hey dave") ==');
{
  /* [typed, first name read, surname read] */
  const CAPS = [
    ['dave smith', 'Dave', 'Smith'], ['DAVE SMITH', 'Dave', 'Smith'], ['Dave smith', 'Dave', 'Smith'],
    ['dave Smith', 'Dave', 'Smith'], ['mary-kate o\'neil', 'Mary-Kate', "O'Neil"], ['MARY-KATE O\'NEIL', 'Mary-Kate', "O'Neil"],
    ['Mary-kate O\'neil', 'Mary-Kate', "O'Neil"], ['bob jones', 'Bob', 'Jones'], ['BOB JONES', 'Bob', 'Jones'],
    ['DeShawn McDonald', 'DeShawn', 'McDonald'], ['deshawn mcdonald', 'Deshawn', 'Mcdonald'],
    ['JP Morgan', 'JP', 'Morgan'], ['tj morgan', 'Tj', 'Morgan'], ['TJ MORGAN', 'TJ', 'Morgan'],
    ['Luis de la Cruz', 'Luis', 'de la Cruz'], ['nico du pienaar', 'Nico', 'Du Pienaar']
  ];
  const checkNoLower = (label, text) => ok(label + ': no lower-case name part', typeof text === 'string' && !/\b(dave|bob|mary-kate|smith|jones|o'neil)\b/.test(text), text && text.slice(0, 90));
  for (const [typed, first, last] of CAPS) {
    const t = JSON.stringify(typed);
    /* owner 2026-10-09: no title is ever inferred; with none recorded the greeting is the first name */
    const noTitleWant = ['Dave', 'Bob', 'Luis'].includes(first) ? 'Mr. ' + last : first;
    eq(t + ' no title -> ' + noTitleWant, customerSalutation(typed).salutation, noTitleWant);
    eq(t + ' recorded Mr. -> Mr. ' + last, customerSalutation(typed, { title: 'Mr.' }).salutation, 'Mr. ' + last);
    eq(t + ' properFirstName', properFirstName(typed), first);
  }
  /* ...a one-word name with a recorded title (the "Mr. dave" the owner saw) */
  eq('"dave" with Mr. -> Mr. Dave', customerSalutation('dave', { title: 'Mr.' }).salutation, 'Mr. Dave');
  eq('"DAVE" with Ms. -> Ms. Dave', customerSalutation('DAVE', { title: 'Ms.' }).salutation, 'Ms. Dave');
  eq('"mr. dave" typed -> Mr. Dave', customerSalutation('mr. dave').salutation, 'Mr. Dave');
  eq('properFirstName skips a typed honorific', properFirstName('mr. dave smith'), 'Dave');
  eq('properFirstName of a blank name', properFirstName('  '), null);
  eq('"BOB" is a word, not initials', customerSalutation('BOB').salutation, 'Bob');
  eq('"JP" is initials, kept', customerSalutation('JP').salutation, 'JP');

  /* every template, for a lower-case name WITHOUT a recorded title (first name) and WITH one (surname) */
  for (const [typed, first, last] of [['dave smith', 'Dave', 'Smith'], ['DAVE SMITH', 'Dave', 'Smith'], ["mary-kate o'neil", 'Mary-Kate', "O'Neil"]]) {
    for (const [mode, title, want] of [['no title', null, first === 'Dave' ? 'Mr. ' + last : first], ['title Mr.', 'Mr.', 'Mr. ' + last]]) {
      const o = { id: 'c1', customer_name: typed, title };
      const L = typed + ' / ' + mode;
      const has = (label, text) => { ok(label + ' [' + L + '] reads "' + want + '"', typeof text === 'string' && text.indexOf(want) !== -1, text && text.slice(0, 90)); checkNoLower(label + ' [' + L + ']', text); };
      has('day-before', dayBeforeRouteText({ customerName: typed, customerTitle: title, ...route }));
      has('day-before update', dayBeforeUpdateText({ customerName: typed, customerTitle: title, ...route }));
      has('running late', customerUpdateDraft({ customerName: typed, customerTitle: title, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text);
      has('day-after check-in', dayAfterText({ order: o, driverFirstName: 'Lowell', ...dayAfter }));
      for (const v of acknowledgmentVariants(o, 'OPERATOR')) has('ACK ' + v.id, v.text);
      has('reviewer thank-you', thankYouText(typed, 'BRAY', title));
      has('service recovery', serviceFollowUpText(typed, 'BRAY', title));
      has('old comms day-before', dayBeforeText(o));
      has('long-distance fee text', customerFeeText({ surchargeCents: 2500, totalCents: 32500, customerName: typed, title, actor: 'BRAY' }));
      /* the reorder ask and its follow-up: "Hi Dave," with no title, "Hi Mr. Smith," with one */
      const rg = reorderDraft({ customer_name: typed, title, trigger_model: 'ELAPSED' }, 'BRAY');
      has('reorder ask', rg.text);
      has('reorder follow-up', reorderFollowUp({ customer_name: typed, title }, 'BRAY').text);
    }
  }
  /* a first name only with a stored title: "Hi Mr. Dave", and the reorder greeting too */
  eq('reorder, one-word lower-case name, stored Mr.: "Hi Mr. Dave"', reorderDraft({ customer_name: 'dave', title: 'Mr.' }, 'BRAY').text.split(',')[0], 'Hi Mr. Dave');
  eq('reorder, one-word upper-case name, nothing stored: "Hi Dave"', reorderDraft({ customer_name: 'DAVE' }, 'BRAY').text.split(',')[0], 'Hi Dave');
  eq('reorder, linked identity surname stored lower-case, recorded Mr.', reorderDraft({ customer_name: 'dave', title: 'Mr.', name_from: 'IDENTITY', surname: 'o\'neil', trigger_model: 'ANNIVERSARY' }, 'BRAY').text.split(',')[0], "Hi Mr. O'Neil");
  /* the Operator's card labels */
  const { customerMessagesDue } = await import('../../functions/_lib/messages.mjs');
  ok('messages.mjs labels customers through properFirstName', /properFirstName\(full\)/.test(readFileSync(join(ROOT, 'functions/_lib/messages.mjs'), 'utf8')));
  for (const f of ['functions/api/operator/thank-reviewer.js',
                   'functions/api/operator/messages-due.js', 'functions/api/operator/today.js']) {
    ok(f + ' labels a customer through properFirstName, not a raw split', /properFirstName\(/.test(readFileSync(join(ROOT, f), 'utf8')));
  }
}

console.log('\n== 4. the Driver texts never block a driver: the recorded title, the first name, or a plain greeting and a flag ==');
{
  const M = HSF.MESSAGES;
  /* A RECORDED title: the title + the surname. */
  const eta = M.preArrival({ partOfDay: 'MORNING', title: 'Mr.', name: NICO, driver: 'Lowell', eta: '9:05 AM' });
  checkText('driver ETA', eta);
  ok('  starts "Good morning, Mr. Du Pienaar."', eta.indexOf('Good morning, Mr. Du Pienaar.') === 0, eta);
  /* NO recorded title (owner 2026-10-12): an OBVIOUS first name earns Mr./Ms. + the surname ("Ms. Rimm"), never the blanket
     "Mr." of the 10/9 production defect; an unlisted or unisex name is the first name. */
  const etaRick = M.preArrival({ partOfDay: 'MORNING', title: '', name: 'Martha Rimm', driver: 'Lowell', eta: '9:05 AM' });
  ok('driver ETA with no recorded title: an obvious first name is Ms. + the surname', etaRick.indexOf('Good morning, Ms. Rimm. This is Lowell') === 0, etaRick);
  ok('  never "Mr." for Martha', !/Mr\./.test(etaRick), etaRick);
  eq('driver thank-you draft with no recorded title', M.thankYouDraft({ title: '', name: 'Martha Rimm' }).slice(0, 22), 'Thank you, Ms. Rimm. Y');
  eq('driver review-link draft with no recorded title', M.reviewLinkDraft({ title: '', name: 'Martha Rimm', link: 'https://x' }).slice(0, 28), 'Thank you again, Ms. Rimm. H');
  ok('driver absentEnough with no recorded title', M.absentEnough({ partOfDay: 'AFTERNOON', title: '', name: 'Kathryn Hillingham' }).indexOf('Good afternoon, Ms. Hillingham. I stopped by') === 0);
  /* A recorded title with a surname still wins over the first name. */
  eq('driver thank-you draft with a recorded Mrs.', M.thankYouDraft({ title: 'Mrs.', name: 'Martha Rimm' }).slice(0, 25), 'Thank you, Mrs. Rimm. You');
  /* NOTHING usable (blank, lone initial, household): a plain greeting, still sendable. */
  const etaBlank = M.preArrival({ partOfDay: 'MORNING', title: '', name: 'J.', driver: 'Lowell', eta: '9:05 AM' });
  ok('driver ETA with no usable name: a neutral greeting, still sendable', etaBlank.indexOf('Good morning. This is Lowell') === 0, etaBlank);
  for (const k of ['absentEnough', 'absentNotEnough']) {
    const t = M[k]({ partOfDay: 'AFTERNOON', title: 'Mr.', name: NICO });
    checkText('driver ' + k, t);
    const c = M[k]({ partOfDay: 'AFTERNOON', title: '', name: 'The Smith Family' });
    ok('driver ' + k + ' with no usable name: neutral', c.indexOf('Good afternoon. I stopped by') === 0 && !/Smith/.test(c), c);
  }
  checkText('driver thank-you draft', M.thankYouDraft({ title: 'Mr.', name: NICO }));
  checkText('driver review link draft', M.reviewLinkDraft({ title: 'Mr.', name: NICO, link: 'https://x' }));
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('app.js passes the WHOLE name to the templates, never a first name',
     !/firstName:\s*firstNameOf\(s\.name\)/.test(app) && /name: s\.name/.test(app));
  ok('app.js shows CUSTOMER LAST NAME NEEDED on the text screens', /function lastNameFlagHtml/.test(app) &&
     (app.match(/lastNameFlagHtml\(s\)/g) || []).length >= 4);
}

console.log('\n== 4b. no template anywhere still greets by first name ==');
{
  const files = ['functions/_lib/day-before.mjs', 'functions/_lib/promise-risk.mjs',
    'functions/_lib/customer-follow-up.mjs', 'functions/_lib/acknowledgment.mjs', 'functions/_lib/review-match.mjs', 'functions/_lib/comms.mjs',
    'functions/_lib/messages.mjs', 'sop-data.js'];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    ok(f + ' builds no first-name greeting',
       !/'(Hi|Hey|Thank you,?) '\s*\+\s*(first\b|firstName\(|firstNameOf\(|customerFirstName|d\.firstName)/.test(src) &&
       !/customerFirstName/.test(src), null);
    ok('  and asks the one helper', f === 'sop-data.js' ? /HSF\.customerSalutation = function/.test(src)
       : /from '\.\/customer-name\.mjs'/.test(src) || /customerSalutation|salutationOrNull/.test(src), null);
  }
}

console.log('\n== 5. the window in the text actually sent ==');
{
  const t = dayBeforeRouteText({ customerName: NICO, ...route });
  const w = parseSentWindow(t);
  ok('the generated text reads back as its own window', w && w.start === 480 && w.end === 840, w);
  const edited = t.replace('8:00 AM and 2:00 PM', '7:30 AM and 3:00 PM');
  const e = parseSentWindow(edited);
  ok('an edited window is the edited one', e && e.start === 450 && e.end === 900, e);
  ok('"between 8 and 2 PM" is 8 AM to 2 PM', (() => { const x = parseSentWindow('between 8 and 2 PM'); return x && x.start === 480 && x.end === 840; })());
  ok('"from 9am to noon"', (() => { const x = parseSentWindow('from 9am to noon'); return x && x.start === 540 && x.end === 720; })());
  ok('"1-3 pm"', (() => { const x = parseSentWindow('arriving 1-3 pm'); return x && x.start === 780 && x.end === 900; })());
  eq('no window at all', parseSentWindow('Lowell will text you tomorrow.'), null);
  eq('bare numbers are not a window', parseSentWindow('We will bring 2 to 3 bundles.'), null);
  eq('a phone number is not a window', parseSentWindow('Call 770-555-1234 with questions.'), null);
  const two = parseSentWindow('between 8:00 AM and 2:00 PM, or between 1:00 PM and 4:00 PM');
  ok('two different windows are ambiguous', two && two.ambiguous === true, two);
  const same = parseSentWindow('between 8:00 AM and 2:00 PM. Again, 8:00 AM to 2:00 PM.');
  ok('the same window twice is one window', same && same.start === 480 && same.end === 840, same);

  const fromText = sentWindowToStore({ bodyText: edited, confirmedStart: 480, confirmedEnd: 840, confirmed: true });
  ok('the words win over anything the client says', fromText.start === 450 && fromText.end === 900 && fromText.source === 'SENT_TEXT', fromText);
  const noWords = sentWindowToStore({ bodyText: 'See you tomorrow!', confirmedStart: 480, confirmedEnd: 840, confirmed: false });
  ok('no window in the words and nothing confirmed: nothing stored (never the generated range)',
     noWords.source === null && noWords.start === null, noWords);
  const confirmed = sentWindowToStore({ bodyText: 'See you tomorrow!', confirmedStart: 420, confirmedEnd: 900, confirmed: true });
  ok('no window in the words: the one the Operator confirmed', confirmed.source === 'OPERATOR_CONFIRMED' &&
     confirmed.start === 420 && confirmed.end === 900, confirmed);
  const backwards = sentWindowToStore({ bodyText: '', confirmedStart: 900, confirmedEnd: 420, confirmed: true });
  eq('a backwards confirmed window is refused', backwards.source, null);
}

console.log('\n== 5b. the sent-window table: word boundaries, tails, and which promise ==');
for (const [t, want] of WINDOWS) eq('  ' + JSON.stringify(t.slice(0, 60)), normWindow(parseSentWindow(t)), want);
{
  const two = sentWindowToStore({ bodyText: 'We arrive 8 AM to 2 PM; or 1 PM to 4 PM if that is easier.' });
  ok('two windows are stored as nothing and handed back so the sheet can say so',
     two.source === null && two.ambiguous === true && Array.isArray(two.windows) && two.windows.length === 2, two);
}

console.log('\n== 6. the Operator sheet previews the same window the server will store ==');
{
  /* The sheet's msgSentWindow is a preview; the server re-reads the words and wins. They must
     still agree, or Lyle would be shown one window and HSF would record another. */
  const src = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const start = src.indexOf('function msgSentWindow(text)');
  const end = src.indexOf('\n  }\n', start);
  ok('the sheet has its preview reader', start !== -1 && end !== -1);
  const box = { };
  vm.createContext(box);
  vm.runInContext(src.slice(start, end + 4) + '\nthis.msgSentWindow = msgSentWindow;', box);
  const samples = [
    dayBeforeRouteText({ customerName: NICO, ...route }),
    'between 7:30 AM and 3:00 PM', 'between 8 and 2 PM', 'from 9am to noon', 'arriving 1-3 pm',
    'Lowell will text you tomorrow.', 'We will bring 2 to 3 bundles.', 'Call 770-555-1234.',
    'between 8:00 AM and 2:00 PM, or between 1:00 PM and 4:00 PM',
    dayBeforeUpdateText({ customerName: NICO, ...route, rangeStart: 600, rangeEnd: 690 })
  ];
  for (const t of samples.concat(WINDOWS.map((w) => w[0]))) {
    const a = parseSentWindow(t), b = box.msgSentWindow(t);
    eq('  ' + JSON.stringify(t.slice(0, 40)), normWindow(b), normWindow(a));
  }
  /* THE ASK SAYS WHY. With two windows in the text, "no time window" sent Lyle looking for a
     time that was there twice. */
  const askStart = src.indexOf('function msgWindowAskWords(ambiguous)');
  ok('the sheet words its ask by cause', askStart !== -1 &&
     /two different times\. Which one did you promise\?/.test(src.slice(askStart, askStart + 600)) &&
     /no time window HSF can read/.test(src.slice(askStart, askStart + 600)));
  ok('  and the live preview picks the wording from the reader',
     /msgWinAskWhy'\)\.textContent = msgWindowAskWords\(!!\(w && w\.ambiguous\)\)/.test(src));
  ok('  and so does the server\'s refusal', /msgWindowAskWords\(!!two\)/.test(src));
  const due = readFileSync(join(ROOT, 'functions/api/operator/messages-due.js'), 'utf8');
  ok('the server refusal for two windows says two different times', /two different times/.test(due));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
