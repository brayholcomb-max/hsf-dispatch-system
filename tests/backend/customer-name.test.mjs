/* HOW A CUSTOMER IS ADDRESSED, AND THE WINDOW ACTUALLY SENT.
 *
 * THE OWNER RULE (FINAL 2026-10-12; restores the 2026-10-08 rule, supersedes the 2026-10-09 "never
 * infer" rule and the 2026-09-25 blanket "Mr."). A title somebody RECORDED (the order's title, or one
 * typed into the name) is used with the LAST name ("Mrs. Webb"). With no recorded title, a first name
 * that is OBVIOUSLY a man's or a woman's gets "Mr. <Last>" / "Ms. <Last>" ("Silas Mercer" is
 * "Mr. Mercer", "Martha Rimm" is "Ms. Rimm") and the answer says `inferred: true`. Anything else
 * (unisex, unlisted, initials, a couple, a household, no surname) is the FIRST name, capitalised
 * properly ("Pat", "Kris", "JP", "Nancy"). A blank name or a lone initial is CUSTOMER LAST NAME
 * NEEDED. A customer named Martha once received 
 * "Mr. Rimm". This suite holds:
 *
 *   1. the one helper, against a table with a recorded title and a table with none;
 *   2. the Driver app's browser copy of it (sop-data.js), against the same tables: every row of
 *      the recorded-title table, every row of the no-title table, and the CAPS table, with and
 *      without a recorded title (hotfix-driver-title-1: the Driver copy no longer defaults to Mr.), `inferred` and the two name
 *      lists included;
 *   3. EVERY customer template: "Mr. <Last>" with a recorded title, Mr./Ms. for an obvious first name or the first name without one, no
 *      em dash, and null (no draft) when there is no usable name;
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
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });

const { customerSalutation, properFirstName, LAST_NAME_NEEDED, LAST_NAME_NEEDED_WORDS, EM_DASH, DEFAULT_TITLE } =
  await import('../../functions/_lib/customer-name.mjs');
const { dayBeforeRouteText, dayBeforeUpdateText } = await import('../../functions/_lib/day-before.mjs');
const { customerUpdateDraft } = await import('../../functions/_lib/promise-risk.mjs');
const { followUpText: dayAfterText } = await import('../../functions/_lib/follow-up.mjs');
const { followUpText: queueFollowUpText } = await import('../../functions/_lib/customer-follow-up.mjs');
const { acknowledgmentVariants, acknowledgmentText } = await import('../../functions/_lib/acknowledgment.mjs');
const { permissionText, linkText } = await import('../../functions/_lib/review-consent.mjs');
const { reviewRequestText } = await import('../../functions/_lib/review-request.mjs');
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

/* THE RECORDED-TITLE TABLE. Each row is run with the title "Mr." recorded on the order, except a row
   that carries its own typed honorific, which is run with nothing recorded so the typed one is what
   is kept. `null` means LAST NAME NEEDED. */
const NAMES = [
  ['Nico Du Pienaar', 'Mr. Du Pienaar'],
  ['Gil Amellingham', 'Mr. Amellingham'],
  ['Casey Callingham', 'Mr. Callingham'],
  /* No last name: the first name with the recorded title, never invented into a surname (owner, 2026-10-03). */
  ['Cassius', 'Mr. Cassius'],
  ['J.', null],
  ['', null],
  ['   ', null],
  [null, null],
  ["Mary-Jo O'Neil", "Mr. O'Neil"],
  ['Lyle Smith Jr.', 'Mr. Smith'],
  ['Lyle Smith, Jr.', 'Mr. Smith'],
  ['Robert Jones III', 'Mr. Jones'],
  ['Pieter van der Benning', 'Mr. van der Benning'],
  ['Luis de la Cruz', 'Mr. de la Cruz'],
  ['Lyle St. James', 'Mr. St. James'],
  ['Ana Garcia-Lopez', 'Mr. Garcia-Lopez'],
  ['  Mark    Webb  ', 'Mr. Webb'],
  ['mark webb', 'Mr. Webb'],
  ['NICO DU PIENAAR', 'Mr. Du Pienaar'],
  ['Robert (Bob) Smith', 'Mr. Smith'],
  ['Smith, Lyle', 'Mr. Smith'],
  ['Lyle S.', 'Mr. Lyle'],
  ['Van Morrison', 'Mr. Morrison'],
  ['Mr. Lyle Webb', 'Mr. Webb'],
  ['Mrs. Ann Webb', 'Mrs. Webb'],
  ['Lyle and Mary Smith', 'Mr. Smith'],
  ['Mark Webb 2', 'Mr. Webb'],
  ['Cassius 2', 'Mr. Cassius'],
  /* A title typed into the name with only the surname after it: the one word IS the surname, and
     a typed Mrs./Dr. is kept like a recorded one. */
  ['Mr. Smith', 'Mr. Smith'],
  ['Mrs. Johnson', 'Mrs. Johnson'],
  ['Dr. Lee', 'Dr. Lee'],
  ['mr smith', 'Mr. Smith'],
  ['Mr. Du Pienaar', 'Mr. Du Pienaar'],
  ['Mr. Smith, Jr.', 'Mr. Smith'],
  ['Mr. S.', null],
  ['Mr.', null],
  /* A household name is a surname, and the owner rule still applies. */
  ['The Smith Family', 'Mr. Smith'],
  ['Smith Family', 'Mr. Smith'],
  ['Smith Household', 'Mr. Smith'],
  ['The Smith Residence', 'Mr. Smith'],
  ['the smith family', 'Mr. Smith'],
  ['The Lyle Smith Family', 'Mr. Smith'],
  ['Family', null],
  ['The Smiths', null]
];

/* A name that carries its own honorific is run with no recorded title. */
const typedHonorific = (name) => /^(mr|mrs|ms|miss|dr)\.?(\s|$)/i.test(String(name || '').trim());
const titleFor = (name) => (typedHonorific(name) ? null : 'Mr.');

/* THE NO-TITLE TABLE (owner rule 2026-10-12). Nothing recorded: an OBVIOUS first name gets Mr./Ms. + the
   surname (`inferred`), everything else the first name, capitalised properly. `null` means LAST NAME NEEDED. */
const NO_TITLE = [
  /* the owner's own examples */
  ['Silas Mercer', 'Mr. Mercer'],
  ['Shawn Brandt', 'Mr. Brandt'],
  ['Scott Mansworth', 'Mr. Mansworth'],
  ['Colin Lyllingham', 'Mr. Lyllingham'],
  ['Martha Rimm', 'Ms. Rimm'],
  ['Kathryn Hillingham', 'Ms. Hillingham'],
  ['Doreen Pitts', 'Ms. Pitts'],
  ['Teresa Lopez', 'Ms. Lopez'],
  ['Nancy Drew', 'Ms. Drew'],
  /* ambiguous, unisex, initials: the first name alone */
  ['Pat Smith', 'Pat'],
  ['Kris Chellingham', 'Kris'],
  ['Jordan Hale', 'Jordan'],
  ['Taylor Brooks', 'Taylor'],
  ['Casey Callingham', 'Casey'],
  ['Chris Moon', 'Chris'],
  ['Jamie Fox', 'Jamie'],
  ['Kelly Ames', 'Kelly'],
  ['Robin Page', 'Robin'],
  ['Nico Du Pienaar', 'Nico'],
  /* one case is title-cased, then read like any other name */
  ['martha rimm', 'Ms. Rimm'],
  ['MARTHA RIMM', 'Ms. Rimm'],
  ['DAVE SMITH', 'Mr. Smith'],
  ['Dave Smith', 'Mr. Smith'],
  ['JP Morgan', 'JP'],
  ['JP MORGAN', 'JP'],
  ['TJ smith', 'TJ'],
  ['BOB SMITH', 'Mr. Smith'],
  ['BOB', 'Bob'],
  ['JOE SMITH', 'Mr. Smith'],
  ['DeShawn Brown', 'DeShawn'],
  ['Mary-Jo O\'Neil', 'Mary-Jo'],
  ['mary-jo o\'neil', 'Mary-Jo'],
  ['Lyle Smith Jr.', 'Mr. Smith'],
  ['Smith, Lyle', 'Mr. Smith'],
  ['Robert (Bob) Smith', 'Mr. Smith'],
  ['  Mark    Webb  ', 'Mr. Webb'],
  /* a couple or a household is not one man: the first name */
  ['Lyle and Mary Smith', 'Lyle'],
  ['Tom & Jane Lee', 'Tom'],
  ['The Lyle Smith Family', 'Lyle'],
  /* no surname: never a title for a bare first name */
  ['Nancy', 'Nancy'],
  ['Cassius', 'Cassius'],
  ['cassius', 'Cassius'],
  ['Lyle S.', 'Lyle'],
  /* typed titles are titles somebody chose: kept with the surname */
  ['Mr. Smith', 'Mr. Smith'],
  ['Mrs. Ann Webb', 'Mrs. Webb'],
  ['Dr. Lee', 'Dr. Lee'],
  /* nothing honest to say */
  ['J.', null],
  ['', null],
  [null, null],
  ['Mr. S.', null],
  ['Mr.', null],
  ['The Smith Family', null],
  ['Smith Household', null],
  ['Family', null]
];

console.log('\n== 1. the helper: a recorded title + last name, never invented ==');
for (const [name, want] of NAMES) {
  const a = customerSalutation(name, { title: titleFor(name) });
  eq(JSON.stringify(name) + ' (title ' + titleFor(name) + ') -> ' + JSON.stringify(want), a.salutation, want);
  if (want === null) {
    eq('  ' + JSON.stringify(name) + ' says why', a.reason, LAST_NAME_NEEDED);
    eq('  and in the Operator\'s words', a.words, 'CUSTOMER LAST NAME NEEDED');
  }
}
console.log('\n== 1b. no recorded title: Mr./Ms. for an obvious first name, otherwise the first name (owner 2026-10-12) ==');
for (const [name, want] of NO_TITLE) {
  const a = customerSalutation(name);
  eq(JSON.stringify(name) + ' (no title) -> ' + JSON.stringify(want), a.salutation, want);
  if (want === null) {
    eq('  ' + JSON.stringify(name) + ' says why', a.reason, LAST_NAME_NEEDED);
    eq('  and in the Operator\'s words', a.words, 'CUSTOMER LAST NAME NEEDED');
  } else if (/^(Mr|Ms)\. /.test(want)) {
    ok('  ' + JSON.stringify(name) + (typedHonorific(name) ? ' is a TYPED title, not inferred' : ' is an INFERRED title from an obvious first name'), a.inferred === !typedHonorific(name) && a.title === want.slice(0, 3) && a.firstNameOnly !== true, a);
  } else if (!/^(Mr|Mrs|Ms|Miss|Dr)\./.test(want)) {
    ok('  ' + JSON.stringify(name) + ' is a first name, not a title', !/(^|\s)(Mr|Mrs|Ms|Miss)\.?(\s|$)/.test(a.salutation) && a.firstNameOnly === true && a.title === null && a.inferred === false, a);
  }
}
eq('"Martha Rimm" with no title: the production defect, never "Mr. Rimm" (obvious first name: Ms.)', customerSalutation('Martha Rimm').salutation, 'Ms. Rimm');
eq('"Silas Mercer" with no title is "Mr. Mercer", inferred', JSON.stringify([customerSalutation('Silas Mercer').salutation, customerSalutation('Silas Mercer').inferred]), '["Mr. Mercer",true]');
eq('a RECORDED Mrs. wins over the name list: "Mrs. Rimm"', customerSalutation('Martha Rimm', { title: 'Mrs.' }).salutation, 'Mrs. Rimm');
eq('  and is not marked inferred', customerSalutation('Martha Rimm', { title: 'Mrs.' }).inferred, false);
eq('a RECORDED Mr. on a woman\'s name is kept: the owner chose it', customerSalutation('Martha Rimm', { title: 'Mr.' }).salutation, 'Mr. Rimm');
eq('"Nancy" with no last name and no title is "Nancy", never "Ms. Nancy"', customerSalutation('Nancy').salutation, 'Nancy');
eq('"Nancy" with a recorded title is "Miss Nancy" (existing rule)', customerSalutation('Nancy', { title: 'Mrs.' }).salutation, 'Miss Nancy');
eq('a one-word obvious first name is never given a title', customerSalutation('Silas').salutation, 'Silas');
eq('an ambiguous name is never given a title even with a surname', customerSalutation('Pat Smith').title, null);
eq('"Martha Rimm" with title Ms.', customerSalutation('Martha Rimm', { title: 'Ms.' }).salutation, 'Ms. Rimm');
eq('"Martha Rimm" with title Mr.', customerSalutation('Martha Rimm', { title: 'Mr.' }).salutation, 'Mr. Rimm');
eq('"martha rimm" with title Ms. is capitalised', customerSalutation('martha rimm', { title: 'Ms.' }).salutation, 'Ms. Rimm');
eq('the surname is still reported for internal labels (where-trucks)', customerSalutation('Pat Rick').lastName, 'Rick');
eq('  and for an inferred title too', customerSalutation('Martha Rimm').lastName, 'Rick');
{
  const { obviousTitleFor, OBVIOUS_MALE_NAMES, OBVIOUS_FEMALE_NAMES } = await import('../../functions/_lib/customer-name.mjs');
  const male = new Set(OBVIOUS_MALE_NAMES);
  ok('no name is on BOTH lists', OBVIOUS_FEMALE_NAMES.every((n) => !male.has(n)), OBVIOUS_FEMALE_NAMES.filter((n) => male.has(n)));
  const UNISEX = ['pat', 'jordan', 'taylor', 'casey', 'chris', 'kris', 'jamie', 'kelly', 'robin', 'alex', 'sam', 'lee', 'terry', 'tracy', 'shannon',
    'jesse', 'drew', 'dana', 'jean', 'kim', 'riley', 'morgan', 'cameron', 'avery', 'quinn', 'leslie', 'ashley', 'devon', 'skyler', 'reese', 'peyton', 'alexis', 'stacy'];
  ok('no unisex name is on either list', UNISEX.every((n) => !obviousTitleFor(n)), UNISEX.filter((n) => obviousTitleFor(n)));
  ok('the owner\'s male examples are on the list', ['silas', 'shawn', 'scott', 'colin', 'warrick', 'william'].every((n) => obviousTitleFor(n) === 'Mr.'));
  ok('the owner\'s female examples are on the list', ['martha', 'kathryn', 'teresa', 'nancy', 'doreen'].every((n) => obviousTitleFor(n) === 'Ms.'));
  ok('initials are never read', obviousTitleFor('JP') === null && obviousTitleFor('TJ') === null && obviousTitleFor('J.') === null);
}
eq('DEFAULT_TITLE is null: `x || DEFAULT_TITLE` is no title', DEFAULT_TITLE, null);

console.log('\n== 1c. a recorded title outranks, a title is never echoed from junk ==');
eq('a recorded title outranks the default', customerSalutation('Ann Webb', { title: 'Mrs' }).salutation, 'Mrs. Webb');
eq('  Dr. too', customerSalutation('Ann Webb', { title: 'dr.' }).salutation, 'Dr. Webb');
eq('  a title field with junk in it is ignored, not echoed (the name list still applies)', customerSalutation('Ann Webb', { title: 'Sir Lord' }).salutation, 'Ms. Webb');
eq('  junk title on an ambiguous name: the first name', customerSalutation('Pat Webb', { title: 'Sir Lord' }).salutation, 'Pat');
eq('  and a title never invents a last name: Mr. + the first name', customerSalutation('Cassius', { title: 'Mr.' }).salutation, 'Mr. Cassius');
eq('  Ms./Mrs./Miss with no last name reads Miss + the first name', customerSalutation('Nancy', { title: 'Ms.' }).salutation, 'Miss Nancy');
eq('  and says it is a first name only', customerSalutation('Nancy', { title: 'Mrs.' }).firstNameOnly, true);
eq('a recorded title outranks a typed one', customerSalutation('Mr. Johnson', { title: 'Mrs.' }).salutation, 'Mrs. Johnson');
eq('a typed Dr. is kept when nothing is recorded', customerSalutation('Dr. Lee', { title: '' }).salutation, 'Dr. Lee');

console.log('\n== 2. the Driver app\'s copy agrees with the server, name for name ==');
const ctx = { console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const HSF = ctx.HSF;
ok('sop-data.js exports customerSalutation', typeof HSF.customerSalutation === 'function');
/* PARITY, FIELD FOR FIELD. The Driver copy (sop-data.js) is a port of the server helper, so every row of
   every table is run through BOTH, with and without a recorded title, and the whole answer is compared
   (ok, salutation, lastName, title, firstNameOnly, inferred), not just the greeting string. (hotfix-driver-title-1,
   2026-10-09: the Driver copy used to end in `recorded || 'Mr.'`, which greeted a customer with no recorded
   title as "Mr. Rimm".) The CAPS table (section 3e) is added below once it is defined. */
const parityRows = [];
for (const [name] of NAMES) { parityRows.push([name, titleFor(name)]); parityRows.push([name, null]); }
for (const [name] of NO_TITLE) { parityRows.push([name, null]); parityRows.push([name, 'Ms.']); parityRows.push([name, 'Mr.']); parityRows.push([name, 'Mrs.']); }
const parity = (name, t) => {
  const srv = customerSalutation(name, { title: t });
  const brw = HSF.customerSalutation(name, t || '');
  const pick = (a) => ({ ok: a.ok, salutation: a.salutation, lastName: a.lastName, title: a.title, firstNameOnly: !!a.firstNameOnly, inferred: !!a.inferred });
  eq('  browser == server ' + JSON.stringify(name) + ' (title ' + t + ')', JSON.stringify(pick(brw)), JSON.stringify(pick(srv)));
};
for (const [name, t] of parityRows) parity(name, t);
{
  /* THE TWO NAME LISTS ARE THE SAME IN BOTH COPIES, and every listed name gets the same title from both. */
  const { OBVIOUS_MALE_NAMES, OBVIOUS_FEMALE_NAMES, obviousTitleFor } = await import('../../functions/_lib/customer-name.mjs');
  eq('  browser male list == server male list', HSF.OBVIOUS_MALE_NAMES.split(' ').sort().join(' '), OBVIOUS_MALE_NAMES.slice().sort().join(' '));
  eq('  browser female list == server female list', HSF.OBVIOUS_FEMALE_NAMES.split(' ').sort().join(' '), OBVIOUS_FEMALE_NAMES.slice().sort().join(' '));
  const probe = OBVIOUS_MALE_NAMES.concat(OBVIOUS_FEMALE_NAMES, ['pat', 'jordan', 'kris', 'jp', 'tj', 'nico', 'zzz', '']);
  eq('  browser obviousTitleFor == server for every listed and probe name',
    JSON.stringify(probe.map((n) => HSF.obviousTitleFor(n))), JSON.stringify(probe.map((n) => obviousTitleFor(n))));
  /* every listed name, run as "<name> Lastname" with no title, agrees field for field */
  for (const n of probe.filter(Boolean)) parity(n[0].toUpperCase() + n.slice(1) + ' Zeller', null);
}
eq('  browser: "Martha Rimm" with no title is "Ms. Rimm", never "Mr. Rimm"', HSF.customerSalutation('Martha Rimm', '').salutation, 'Ms. Rimm');
eq('  browser: "Martha Rimm" with title undefined', HSF.customerSalutation('Martha Rimm').salutation, 'Ms. Rimm');
eq('  browser: "Silas Mercer"', HSF.customerSalutation('Silas Mercer', '').salutation, 'Mr. Mercer');
eq('  browser: "Shawn Brandt"', HSF.customerSalutation('Shawn Brandt', '').salutation, 'Mr. Brandt');
eq('  browser: "Pat Smith" is just "Pat"', HSF.customerSalutation('Pat Smith', '').salutation, 'Pat');
eq('  browser: "Kris Chellingham" is just "Kris"', HSF.customerSalutation('Kris Chellingham', '').salutation, 'Kris');
eq('  browser: "Nancy" alone', HSF.customerSalutation('Nancy', '').salutation, 'Nancy');
eq('  browser: a recorded Mrs. wins on "Martha Rimm"', HSF.customerSalutation('Martha Rimm', 'Mrs.').salutation, 'Mrs. Rimm');
eq('  browser: "Kathryn Hillingham"', HSF.customerSalutation('Kathryn Hillingham', '').salutation, 'Ms. Hillingham');
eq('  browser: "JP Morgan" keeps the initials', HSF.customerSalutation('JP Morgan', '').salutation, 'JP');
eq('  browser: "Scott Mansworth"', HSF.customerSalutation('Scott Mansworth', '').salutation, 'Mr. Mansworth');
eq('  browser: "Colin Lyllingham"', HSF.customerSalutation('Colin Lyllingham', '').salutation, 'Mr. Lyllingham');
eq('  browser: "Ann Webb" with Mrs. is "Mrs. Webb"', HSF.customerSalutation('Ann Webb', 'Mrs.').salutation, 'Mrs. Webb');
eq('  browser: an ambiguous name with no title is flagged firstNameOnly with no title', JSON.stringify([HSF.customerSalutation('Pat Rick', '').firstNameOnly, HSF.customerSalutation('Pat Rick', '').title, HSF.customerSalutation('Pat Rick', '').inferred]), '[true,null,false]');
eq('  browser: an obvious name is flagged inferred, not firstNameOnly', JSON.stringify([HSF.customerSalutation('Martha Rimm', '').firstNameOnly, HSF.customerSalutation('Martha Rimm', '').title, HSF.customerSalutation('Martha Rimm', '').inferred]), '[false,"Ms.",true]');
eq('  browser: still reports the surname for labels', HSF.customerSalutation('Martha Rimm', '').lastName, 'Rick');
eq('  browser: greetName with no title', HSF.greetName('', 'Martha Rimm'), 'Ms. Rimm');
eq('  browser: greetName with no title, ambiguous name', HSF.greetName('', 'Pat Rick'), 'Pat');
eq('  browser: greetName with a recorded Mrs.', HSF.greetName('Mrs.', 'Martha Rimm'), 'Mrs. Rimm');
eq('  browser: greetName of a blank name', HSF.greetName('', ''), null);
eq('  browser: greetSuffix with no title', HSF.greetSuffix({ title: '', name: 'Martha Rimm' }), ', Ms. Rimm');
eq('  browser: greetSuffix with no title, ambiguous name', HSF.greetSuffix({ title: '', name: 'Pat Rick' }), ', Pat');
eq('  browser: greetSuffix of a blank name', HSF.greetSuffix({ title: 'Mr.', name: '' }), '');
eq('  browser keeps a recorded title', HSF.customerSalutation('Ann Webb', 'Mrs.').salutation, 'Mrs. Webb');
eq('  browser: a recorded title outranks a typed one', HSF.customerSalutation('Mr. Johnson', 'Mrs.').salutation, 'Mrs. Johnson');
eq('  the flag words are the same', HSF.LAST_NAME_NEEDED_WORDS, LAST_NAME_NEEDED_WORDS);

/* What every drafted customer text must look like. */
const FIRST_NAME_GREETING = /\b(Hi|Hey|Hello|Thank you|Thanks|morning|afternoon|evening),? (Nico|Mark|Pat)\b/;
function checkText(label, text, want = 'Mr. Du Pienaar') {
  ok(label + ': drafted', typeof text === 'string' && text.length > 0, text);
  if (typeof text !== 'string') return;
  ok(label + ': addresses ' + want, text.indexOf(want) !== -1, text.slice(0, 80));
  ok(label + ': no first-name greeting', !FIRST_NAME_GREETING.test(text), text.slice(0, 80));
  ok(label + ': no em dash', !EM_DASH.test(text), text);
}

console.log('\n== 3. every customer template, for "Nico Du Pienaar" with a recorded Mr. and for "J." ==');
const NICO = 'Nico Du Pienaar';
const order = { id: 'o1', customer_name: NICO, title: 'Mr.' };   /* a RECORDED title: the surname is used */
const cassius = { id: 'o2', customer_name: 'J.' };
const route = { driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 480, rangeEnd: 840, actor: 'BRAY' };

checkText('day-before', dayBeforeRouteText({ customerName: NICO, customerTitle: 'Mr.', ...route }));
eq('day-before, no last name: no draft', dayBeforeRouteText({ customerName: 'J.', ...route }), null);
checkText('day-before update', dayBeforeUpdateText({ customerName: NICO, customerTitle: 'Mr.', ...route }));
eq('day-before update, no last name: no draft', dayBeforeUpdateText({ customerName: 'J.', ...route }), null);

const late = customerUpdateDraft({ customerName: NICO, customerTitle: 'Mr.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
checkText('running late', late.text);
const lateCassius = customerUpdateDraft({ customerName: 'J.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
eq('running late, no last name: no draft', lateCassius.text, null);
eq('  and the reason is LAST_NAME_NEEDED', lateCassius.reason, 'LAST_NAME_NEEDED');
eq('  in the Operator\'s words', lateCassius.blocked_reason, 'CUSTOMER LAST NAME NEEDED');

checkText('day-after check-in', dayAfterText({ customerName: NICO, customerTitle: 'Mr.', driverFirstName: 'Lowell' }));
eq('day-after check-in, no last name: no draft', dayAfterText({ customerName: 'J.', driverFirstName: 'Lowell' }), null);
checkText('follow-up queue text', queueFollowUpText({ order, deliveredByName: 'Lowell Reed', actor: 'BRAY' }));
eq('follow-up queue text, no last name: no draft', queueFollowUpText({ order: cassius, actor: 'BRAY' }), null);

for (const v of acknowledgmentVariants(order, 'OPERATOR')) checkText('ACK ' + v.id, v.text);
eq('ACK, no last name: no variants', acknowledgmentVariants(cassius, 'OPERATOR').length, 0);
eq('ACK, no last name: no text', acknowledgmentText(cassius, { actor: 'OPERATOR' }), null);

checkText('review permission ask', permissionText({ order, actor: 'BRAY' }));
eq('review permission ask, no last name: no draft', permissionText({ order: cassius, actor: 'BRAY' }), null);
checkText('review link', linkText({ order, actor: 'BRAY' }));
eq('review link, no last name: no draft', linkText({ order: cassius, actor: 'BRAY' }), null);
checkText('review ask (order sheet)', reviewRequestText({ order, senderName: 'Bray' }));
eq('review ask, no last name: no draft', reviewRequestText({ order: cassius, senderName: 'Bray' }), null);

checkText('reviewer thank-you', thankYouText(NICO, 'BRAY', 'Mr.'));
eq('reviewer thank-you, no last name: no draft', thankYouText('J.', 'BRAY'), null);
checkText('service recovery', serviceFollowUpText(NICO, 'BRAY', 'Mr.'));
eq('service recovery, no last name: no draft', serviceFollowUpText('J.', 'BRAY'), null);
checkText('old comms day-before', dayBeforeText(order));
eq('old comms day-before, no last name: no draft', dayBeforeText(cassius), null);

console.log('\n== 3b. the sender is who is signed in, never hard-coded ==');
{
  const lyle = dayBeforeRouteText({ customerName: NICO, ...route, actor: 'OPERATOR' });
  const bray = dayBeforeRouteText({ customerName: NICO, ...route, actor: 'BRAY' });
  ok('Lyle signs as Lyle', /this is Lyle with High School Firewood\./.test(lyle) && !/Bray/.test(lyle), lyle);
  ok('Bray signs as Bray', /this is Bray with High School Firewood\./.test(bray) && !/Lyle/.test(bray), bray);
  const nobody = dayBeforeRouteText({ customerName: NICO, ...route, actor: 'ADMIN' });
  ok('with no person signed in it is the company, and says "us"', /this is High School Firewood\./.test(nobody) &&
     /let us know and we'll do our best/.test(nobody), nobody);
}

console.log('\n== 3c. the day-before text is the owner\'s field-proven copy ==');
eq('word for word, with Lowell, tomorrow, 8 to 2, from Bray',
  dayBeforeRouteText({ customerName: 'Mark Webb', customerTitle: 'Mr.', ...route }),
  "Hi Mr. Webb, this is Bray with High School Firewood. Lowell is scheduled to deliver your firewood " +
  "tomorrow, and we expect to arrive between 8:00 AM and 2:00 PM. Lowell will text you a more exact " +
  "arrival time tomorrow before heading your way. If you need a narrower time, let me know and I'll " +
  "do my best to make it work. Thanks for choosing us!");

console.log('\n== 3d. every customer template with NO recorded title and an AMBIGUOUS first name: the first name, never Mr./Ms. ==');
{
  const MARTHA = 'Pat Rick';
  const mo = { id: 'o3', customer_name: MARTHA };
  const noGuess = (label, text) => {
    ok(label + ': drafted', typeof text === 'string' && text.length > 0, text);
    if (typeof text !== 'string') return;
    ok(label + ': greets Pat', /\b(Hi|Thank you|Thanks|Thank you again for trusting High School Firewood),? Pat\b/.test(text), text.slice(0, 80));
    ok(label + ': no guessed Mr./Ms./Mrs.', !/\b(Mr|Mrs|Ms)\.|\bRick\b/.test(text), text.slice(0, 80));
    ok(label + ': no em dash', !EM_DASH.test(text), text);
  };
  noGuess('day-before', dayBeforeRouteText({ customerName: MARTHA, ...route }));
  noGuess('day-before update', dayBeforeUpdateText({ customerName: MARTHA, ...route }));
  noGuess('running late', customerUpdateDraft({ customerName: MARTHA, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text);
  noGuess('day-after check-in', dayAfterText({ customerName: MARTHA, driverFirstName: 'Lowell' }));
  noGuess('follow-up queue text', queueFollowUpText({ order: mo, deliveredByName: 'Lowell Reed', actor: 'BRAY' }));
  for (const v of acknowledgmentVariants(mo, 'OPERATOR')) noGuess('ACK ' + v.id, v.text);
  noGuess('review permission ask', permissionText({ order: mo, actor: 'BRAY' }));
  noGuess('review link', linkText({ order: mo, actor: 'BRAY' }));
  noGuess('review ask (order sheet)', reviewRequestText({ order: mo, senderName: 'Bray' }));
  noGuess('reviewer thank-you', thankYouText(MARTHA, 'BRAY'));
  noGuess('service recovery', serviceFollowUpText(MARTHA, 'BRAY'));
  noGuess('old comms day-before', dayBeforeText(mo));
  /* The same customer WITH a recorded Ms. is "Ms. Rimm". */
  const ms = { ...mo, title: 'Ms.' };
  for (const v of acknowledgmentVariants(ms, 'OPERATOR')) {
    ok('ACK ' + v.id + ' with a recorded Ms.: Ms. Rimm', v.text.indexOf('Ms. Rimm') !== -1 && !/Pat/.test(v.text), v.text.slice(0, 80));
  }
  eq('day-before, no title, an ambiguous name: the first name', dayBeforeRouteText({ customerName: 'Jordan Webb', ...route }).slice(0, 10), 'Hi Jordan,');
  eq('day-before, no title, an obvious name: Mr. + surname', dayBeforeRouteText({ customerName: 'Mark Webb', ...route }).slice(0, 12), 'Hi Mr. Webb,');
}


console.log('\n== 3d2. every customer template with NO recorded title and an OBVIOUS first name: Mr./Ms. + surname (owner 2026-10-12) ==');
{
  for (const [NAME, WANT, FIRST, LAST] of [['Martha Rimm', 'Ms. Rimm', 'Martha', 'Rick'], ['Silas Mercer', 'Mr. Mercer', 'Silas', 'Mercer']]) {
    const mo = { id: 'o4', customer_name: NAME };
    const inferredGreeting = (label, text) => {
      ok(label + ' [' + NAME + ']: drafted', typeof text === 'string' && text.length > 0, text);
      if (typeof text !== 'string') return;
      ok(label + ' [' + NAME + ']: addresses ' + WANT, text.indexOf(WANT) !== -1 && !new RegExp('\\b' + FIRST + '\\b').test(text), text.slice(0, 80));
      ok(label + ' [' + NAME + ']: no em dash', !EM_DASH.test(text), text);
    };
    inferredGreeting('day-before', dayBeforeRouteText({ customerName: NAME, ...route }));
    inferredGreeting('day-before update', dayBeforeUpdateText({ customerName: NAME, ...route }));
    inferredGreeting('running late', customerUpdateDraft({ customerName: NAME, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text);
    inferredGreeting('day-after check-in', dayAfterText({ customerName: NAME, driverFirstName: 'Lowell' }));
    inferredGreeting('follow-up queue text', queueFollowUpText({ order: mo, deliveredByName: 'Lowell Reed', actor: 'BRAY' }));
    for (const v of acknowledgmentVariants(mo, 'OPERATOR')) inferredGreeting('ACK ' + v.id, v.text);
    inferredGreeting('review permission ask', permissionText({ order: mo, actor: 'BRAY' }));
    inferredGreeting('review link', linkText({ order: mo, actor: 'BRAY' }));
    inferredGreeting('review ask (order sheet)', reviewRequestText({ order: mo, senderName: 'Bray' }));
    inferredGreeting('reviewer thank-you', thankYouText(NAME, 'BRAY'));
    inferredGreeting('service recovery', serviceFollowUpText(NAME, 'BRAY'));
    inferredGreeting('old comms day-before', dayBeforeText(mo));
    inferredGreeting('long-distance fee text', customerFeeText({ surchargeCents: 2500, totalCents: 32500, customerName: NAME, actor: 'BRAY' }));
    inferredGreeting('reorder ask', reorderDraft({ customer_name: NAME, trigger_model: 'ELAPSED' }, 'BRAY').text);
    inferredGreeting('reorder follow-up', reorderFollowUp({ customer_name: NAME }, 'BRAY').text);
    /* a RECORDED title still wins over the name list */
    ok('a recorded Mrs. beats the name list [' + NAME + ']', dayBeforeRouteText({ customerName: NAME, customerTitle: 'Mrs.', ...route }).indexOf('Hi Mrs. ' + LAST + ',') === 0);
  }
}

console.log('\n== 3e. names typed in one case are capitalised in EVERY template (owner 2026-10-08: "Mr. dave", "Hey dave") ==');
{
  /* [typed, first name read, surname read, no-title answer] */
  const CAPS = [
    ['dave smith', 'Dave', 'Smith', 'Mr. Smith'], ['DAVE SMITH', 'Dave', 'Smith', 'Mr. Smith'], ['Dave smith', 'Dave', 'Smith', 'Mr. Smith'],
    ['dave Smith', 'Dave', 'Smith', 'Mr. Smith'], ['mary-kate o\'neil', 'Mary-Kate', "O'Neil", 'Mary-Kate'], ['MARY-KATE O\'NEIL', 'Mary-Kate', "O'Neil", 'Mary-Kate'],
    ['Mary-kate O\'neil', 'Mary-Kate', "O'Neil", 'Mary-Kate'], ['bob jones', 'Bob', 'Jones', 'Mr. Jones'], ['BOB JONES', 'Bob', 'Jones', 'Mr. Jones'],
    ['DeShawn McDonald', 'DeShawn', 'McDonald', 'DeShawn'], ['deshawn mcdonald', 'Deshawn', 'Mcdonald', 'Deshawn'],
    ['JP Morgan', 'JP', 'Morgan', 'JP'], ['tj morgan', 'Tj', 'Morgan', 'Tj'], ['TJ MORGAN', 'TJ', 'Morgan', 'TJ'],
    ['Luis de la Cruz', 'Luis', 'de la Cruz', 'Mr. de la Cruz'], ['nico du pienaar', 'Nico', 'Du Pienaar', 'Nico']
  ];
  const checkNoLower = (label, text) => ok(label + ': no lower-case name part', typeof text === 'string' && !/\b(dave|bob|mary-kate|smith|jones|o'neil)\b/.test(text), text && text.slice(0, 90));
  for (const [typed, first, last, bare] of CAPS) {
    const t = JSON.stringify(typed);
    eq(t + ' no title -> ' + bare, customerSalutation(typed).salutation, bare);
    eq(t + ' recorded Mr. -> Mr. ' + last, customerSalutation(typed, { title: 'Mr.' }).salutation, 'Mr. ' + last);
    eq(t + ' properFirstName', properFirstName(typed), first);
    /* the Driver's browser copy reads the CAPS table the same way, with and without a recorded title */
    parity(typed, null);
    parity(typed, 'Mr.');
  }
  /* ...a one-word name with a recorded title (the "Mr. dave" the owner saw) */
  eq('"dave" with Mr. -> Mr. Dave', customerSalutation('dave', { title: 'Mr.' }).salutation, 'Mr. Dave');
  eq('"DAVE" with Ms. -> Miss Dave', customerSalutation('DAVE', { title: 'Ms.' }).salutation, 'Miss Dave');
  eq('"mr. dave" typed -> Mr. Dave', customerSalutation('mr. dave').salutation, 'Mr. Dave');
  eq('properFirstName skips a typed honorific', properFirstName('mr. dave smith'), 'Dave');
  eq('properFirstName of a blank name', properFirstName('  '), null);
  eq('"BOB" is a word, not initials', customerSalutation('BOB').salutation, 'Bob');
  eq('"JP" is initials, kept', customerSalutation('JP').salutation, 'JP');

  /* every template, for a lower-case name WITHOUT a recorded title (first name) and WITH one (surname) */
  for (const [typed, first, last, bare] of [['dave smith', 'Dave', 'Smith', 'Mr. Smith'], ['DAVE SMITH', 'Dave', 'Smith', 'Mr. Smith'], ["mary-kate o'neil", 'Mary-Kate', "O'Neil", 'Mary-Kate']]) {
    for (const [mode, title, want] of [['no title', null, bare], ['title Mr.', 'Mr.', 'Mr. ' + last]]) {
      const o = { id: 'c1', customer_name: typed, title };
      const L = typed + ' / ' + mode;
      const has = (label, text) => { ok(label + ' [' + L + '] reads "' + want + '"', typeof text === 'string' && text.indexOf(want) !== -1, text && text.slice(0, 90)); checkNoLower(label + ' [' + L + ']', text); };
      has('day-before', dayBeforeRouteText({ customerName: typed, customerTitle: title, ...route }));
      has('day-before update', dayBeforeUpdateText({ customerName: typed, customerTitle: title, ...route }));
      has('running late', customerUpdateDraft({ customerName: typed, customerTitle: title, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text);
      has('day-after check-in', dayAfterText({ customerName: typed, customerTitle: title, driverFirstName: 'Lowell' }));
      has('follow-up queue text', queueFollowUpText({ order: o, deliveredByName: 'Lowell Reed', actor: 'BRAY' }));
      for (const v of acknowledgmentVariants(o, 'OPERATOR')) has('ACK ' + v.id, v.text);
      has('review permission ask', permissionText({ order: o, actor: 'BRAY' }));
      has('review link', linkText({ order: o, actor: 'BRAY' }));
      has('review ask', reviewRequestText({ order: o, senderName: 'Bray' }));
      has('reviewer thank-you', thankYouText(typed, 'BRAY', title));
      has('service recovery', serviceFollowUpText(typed, 'BRAY', title));
      has('old comms day-before', dayBeforeText(o));
      has('long-distance fee text', customerFeeText({ surchargeCents: 2500, totalCents: 32500, customerName: typed, title, actor: 'BRAY' }));
      /* the reorder ask and its follow-up: "Hey Dave," with no title, "Hi Mr. Smith," with one */
      const rg = reorderDraft({ customer_name: typed, title, trigger_model: 'ELAPSED' }, 'BRAY');
      has('reorder ask', rg.text);
      has('reorder follow-up', reorderFollowUp({ customer_name: typed, title }, 'BRAY').text);
    }
  }
  /* a first name only with a stored title: "Hey Mr. Dave", and the reorder greeting too */
  eq('reorder, one-word lower-case name, stored Mr.: "Hey Mr. Dave"', reorderDraft({ customer_name: 'dave', title: 'Mr.' }, 'BRAY').text.split(',')[0], 'Hey Mr. Dave');
  eq('reorder, one-word upper-case name, nothing stored: "Hey Dave"', reorderDraft({ customer_name: 'DAVE' }, 'BRAY').text.split(',')[0], 'Hey Dave');
  eq('reorder, linked identity surname stored lower-case, recorded Mr.', reorderDraft({ customer_name: 'dave', title: 'Mr.', name_from: 'IDENTITY', surname: 'o\'neil', trigger_model: 'ANNIVERSARY' }, 'BRAY').text.split(',')[0], "Hi Mr. O'Neil");
  /* the Operator's card labels */
  const { customerMessagesDue } = await import('../../functions/_lib/messages.mjs');
  ok('messages.mjs labels customers through properFirstName', /properFirstName\(full\)/.test(readFileSync(join(ROOT, 'functions/_lib/messages.mjs'), 'utf8')));
  for (const f of ['functions/_lib/follow-up.mjs', 'functions/_lib/customer-follow-up.mjs', 'functions/api/operator/thank-reviewer.js',
                   'functions/api/operator/messages-due.js', 'functions/api/operator/today.js']) {
    ok(f + ' labels a customer through properFirstName, not a raw split', /properFirstName\(/.test(readFileSync(join(ROOT, f), 'utf8')));
  }
  const { followUpTitle } = await import('../../functions/_lib/customer-follow-up.mjs');
  eq('follow-up card title for "dave smith"', followUpTitle('dave smith'), 'Check in with Dave about yesterday');
}

console.log('\n== 4. the Driver texts never block a driver: the recorded title, the first name, or a plain greeting and a flag ==');
{
  const M = HSF.MESSAGES;
  /* A RECORDED title: the title + the surname. */
  const eta = M.preArrival({ partOfDay: 'MORNING', title: 'Mr.', name: NICO, driver: 'Lowell', eta: '9:05 AM' });
  checkText('driver ETA', eta);
  ok('  starts "Good morning, Mr. Du Pienaar."', eta.indexOf('Good morning, Mr. Du Pienaar.') === 0, eta);
  /* NO recorded title, an AMBIGUOUS first name: the FIRST name, never "Mr." (the 10/9 production defect: "Good morning, Mr. Rimm"). */
  const etaRick = M.preArrival({ partOfDay: 'MORNING', title: '', name: 'Pat Rick', driver: 'Lowell', eta: '9:05 AM' });
  ok('driver ETA with no recorded title and an ambiguous name: the first name', etaRick.indexOf('Good morning, Pat. This is Lowell') === 0, etaRick);
  ok('  never "Mr." and never the surname', !/Mr\.|Rick/.test(etaRick), etaRick);
  eq('driver thank-you draft with no recorded title, ambiguous name', M.thankYouDraft({ title: '', name: 'Pat Rick' }).slice(0, 20), 'Thank you, Pat. Your');
  eq('driver review-link draft with no recorded title, ambiguous name', M.reviewLinkDraft({ title: '', name: 'Pat Rick', link: 'https://x' }).slice(0, 26), 'Thank you again, Pat. Here');
  ok('driver absentEnough with no recorded title, ambiguous name', M.absentEnough({ partOfDay: 'AFTERNOON', title: '', name: 'Jordan Hillingham' }).indexOf('Good afternoon, Jordan. I stopped by') === 0);
  /* NO recorded title, an OBVIOUS first name (owner 2026-10-12): Mr./Ms. + the surname, same as the Operator texts. */
  const etaMs = M.preArrival({ partOfDay: 'MORNING', title: '', name: 'Martha Rimm', driver: 'Lowell', eta: '9:05 AM' });
  ok('driver ETA with no recorded title and an obvious woman\'s name: Ms. + surname', etaMs.indexOf('Good morning, Ms. Rimm. This is Lowell') === 0, etaMs);
  ok('driver ETA for "Silas Mercer": Mr. Mercer', M.preArrival({ partOfDay: 'MORNING', title: '', name: 'Silas Mercer', driver: 'Lowell', eta: '9:05 AM' }).indexOf('Good morning, Mr. Mercer. This is Lowell') === 0);
  eq('driver thank-you draft, obvious name', M.thankYouDraft({ title: '', name: 'Martha Rimm' }).slice(0, 25), 'Thank you, Ms. Rimm. Your');
  eq('driver review-link draft, obvious name', M.reviewLinkDraft({ title: '', name: 'Martha Rimm', link: 'https://x' }).slice(0, 31), 'Thank you again, Ms. Rimm. Here');
  ok('driver absentEnough, obvious name', M.absentEnough({ partOfDay: 'AFTERNOON', title: '', name: 'Kathryn Hillingham' }).indexOf('Good afternoon, Ms. Hillingham. I stopped by') === 0);
  ok('driver absentNotEnough, obvious name', M.absentNotEnough({ partOfDay: 'AFTERNOON', title: '', name: 'Shawn Brandt' }).indexOf('Good afternoon, Mr. Brandt. I stopped by') === 0);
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
  const files = ['functions/_lib/day-before.mjs', 'functions/_lib/promise-risk.mjs', 'functions/_lib/follow-up.mjs',
    'functions/_lib/customer-follow-up.mjs', 'functions/_lib/acknowledgment.mjs', 'functions/_lib/review-consent.mjs',
    'functions/_lib/review-request.mjs', 'functions/_lib/review-match.mjs', 'functions/_lib/comms.mjs',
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
