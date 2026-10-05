/* MR. + LAST NAME, AND THE WINDOW ACTUALLY SENT (FIELD RELIABILITY SPRINT 1).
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
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b)), { expected: b });

const { customerSalutation, customerGreeting, greetingFor, LAST_NAME_NEEDED, LAST_NAME_NEEDED_WORDS, EM_DASH } =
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

/* The table. `null` means LAST NAME NEEDED. */
const NAMES = [
  ['Nico Du Pienaar', 'Mr. Du Pienaar'],
  ['Gil Amellingham', 'Mr. Amellingham'],
  ['Casey Callingham', 'Mr. Callingham'],
  /* No last name: the first name, never invented into a surname (owner, 2026-10-03, "Miss Nancy"). */
  ['Cassius', 'Cassius'],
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
  ['Lyle S.', null],
  ['Van Morrison', 'Mr. Morrison'],
  ['Mr. Lyle Webb', 'Mr. Webb'],
  ['Mrs. Ann Webb', 'Mrs. Webb'],
  ['Lyle and Mary Smith', 'Mr. Smith'],
  ['Mark Webb 2', 'Mr. Webb'],
  ['Cassius 2', 'Cassius'],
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

console.log('\n== 1. the helper: Mr. + last name, never invented ==');
for (const [name, want] of NAMES) {
  const a = customerSalutation(name);
  eq(JSON.stringify(name) + ' -> ' + JSON.stringify(want), a.salutation, want);
  if (want === null) {
    eq('  ' + JSON.stringify(name) + ' says why', a.reason, LAST_NAME_NEEDED);
    eq('  and in the Operator\'s words', a.words, 'CUSTOMER LAST NAME NEEDED');
  }
}
eq('a recorded title outranks the default', customerSalutation('Ann Webb', { title: 'Mrs' }).salutation, 'Mrs. Webb');
eq('  Dr. too', customerSalutation('Ann Webb', { title: 'dr.' }).salutation, 'Dr. Webb');
eq('  a title field with junk in it is ignored, not echoed', customerSalutation('Ann Webb', { title: 'Sir Lord' }).salutation, 'Mr. Webb');
eq('  and a title never invents a last name: Mr. + the first name', customerSalutation('Cassius', { title: 'Mr.' }).salutation, 'Mr. Cassius');
/* OWNER RULE 2026-10-05 (supersedes 10/3's "Miss Nancy"): a first name only is "Ms." + the first
   name when a Mrs./Ms./Miss is stored. */
eq('  Ms./Mrs./Miss with no last name reads Ms. + the first name', customerSalutation('Nancy', { title: 'Ms.' }).salutation, 'Ms. Nancy');
eq('  Mrs. and Miss too', [customerSalutation('Nancy', { title: 'Mrs.' }).salutation, customerSalutation('Nancy', { title: 'Miss' }).salutation], ['Ms. Nancy', 'Ms. Nancy']);
eq('  Dr. is kept', customerSalutation('Lee', { title: 'Dr.' }).salutation, 'Dr. Lee');
eq('  and says it is a first name only', customerSalutation('Nancy', { title: 'Mrs.' }).firstNameOnly, true);
eq('a recorded title outranks a typed one', customerSalutation('Mr. Johnson', { title: 'Mrs.' }).salutation, 'Mrs. Johnson');
eq('a typed Dr. is kept when nothing is recorded', customerSalutation('Dr. Lee', { title: '' }).salutation, 'Dr. Lee');

console.log('\n== 1b. the greeting (owner rule 2026-10-05): Hi + surname, Hey + first name ==');
eq('surname known: "Hi Mr. Smith"', customerGreeting('Lyle Smith'), 'Hi Mr. Smith');
eq('  a stored title: "Hi Ms. Webb"', customerGreeting('Ann Webb', { title: 'Ms.' }), 'Hi Ms. Webb');
eq('first name only, Mr. stored: "Hey Mr. Cassius"', customerGreeting('Cassius', { title: 'Mr.' }), 'Hey Mr. Cassius');
eq('first name only, Ms. stored: "Hey Ms. Nancy"', customerGreeting('Nancy', { title: 'Ms.' }), 'Hey Ms. Nancy');
eq('first name only, Mrs. stored: "Hey Ms. Nancy"', customerGreeting('nancy', { title: 'Mrs' }), 'Hey Ms. Nancy');
/* NO TITLE STORED: the existing default for a first name only (10/3) stands, the first name alone;
   DEFAULT_TITLE "Mr." is never guessed onto a first name. */
eq('first name only, no title: "Hey Nancy" (no guessed Mr.)', customerGreeting('Nancy'), 'Hey Nancy');
eq('a completely empty name: no greeting (CUSTOMER LAST NAME NEEDED)', [customerGreeting(''), customerGreeting(null), customerGreeting('   ')], [null, null, null]);
eq('  an initial is still not a name', customerGreeting('Lyle S.'), null);
eq('greetingFor reads the same answer', greetingFor(customerSalutation('Nancy', { title: 'Ms.' })), 'Hey Ms. Nancy');
ok('no em dash in any greeting', !/\u2014/.test([customerGreeting('Nancy', { title: 'Ms.' }), customerGreeting('Lyle Smith')].join(' ')));

console.log('\n== 2. the Driver app\'s copy agrees with the server, name for name ==');
const ctx = { console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const HSF = ctx.HSF;
ok('sop-data.js exports customerSalutation', typeof HSF.customerSalutation === 'function');
/* The Driver copy keeps the old first-name rule until the next Driver release (no Driver release on a
   delivery day, 2026-10-03; HSF_SATURDAY_1003_DEFECTS.md). Every name WITH a last name must agree. */
for (const [name] of NAMES) {
  if (customerSalutation(name).firstNameOnly) continue;
  eq('  browser ' + JSON.stringify(name), HSF.customerSalutation(name, '').salutation, customerSalutation(name).salutation);
}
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

console.log('\n== 3. every customer template, for "Nico Du Pienaar" and for "Cassius" ==');
const NICO = 'Nico Du Pienaar';
const order = { id: 'o1', customer_name: NICO };
const cassius = { id: 'o2', customer_name: 'J.' };
const route = { driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 480, rangeEnd: 840, actor: 'BRAY' };

checkText('day-before', dayBeforeRouteText({ customerName: NICO, ...route }));
eq('day-before, no last name: no draft', dayBeforeRouteText({ customerName: 'J.', ...route }), null);
checkText('day-before update', dayBeforeUpdateText({ customerName: NICO, ...route }));
eq('day-before update, no last name: no draft', dayBeforeUpdateText({ customerName: 'J.', ...route }), null);

const late = customerUpdateDraft({ customerName: NICO, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
checkText('running late', late.text);
const lateCassius = customerUpdateDraft({ customerName: 'J.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' });
eq('running late, no last name: no draft', lateCassius.text, null);
eq('  and the reason is LAST_NAME_NEEDED', lateCassius.reason, 'LAST_NAME_NEEDED');
eq('  in the Operator\'s words', lateCassius.blocked_reason, 'CUSTOMER LAST NAME NEEDED');

checkText('day-after check-in', dayAfterText({ customerName: NICO, driverFirstName: 'Lowell' }));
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

checkText('reviewer thank-you', thankYouText(NICO, 'BRAY'));
eq('reviewer thank-you, no last name: no draft', thankYouText('J.', 'BRAY'), null);
checkText('service recovery', serviceFollowUpText(NICO, 'BRAY'));
eq('service recovery, no last name: no draft', serviceFollowUpText('J.', 'BRAY'), null);
checkText('old comms day-before', dayBeforeText(order));
eq('old comms day-before, no last name: no draft', dayBeforeText(cassius), null);

console.log('\n== 3c. a first name only (owner rule 2026-10-05): every template opens "Hey Ms. Nancy," ==');
{
  const nancy = { id: 'o3', customer_name: 'Nancy', title: 'Ms.' };
  const opens = (l, t, want = 'Hey Ms. Nancy, ') => ok(l + ' opens ' + JSON.stringify(want), typeof t === 'string' && t.indexOf(want) === 0 && !/\u2014/.test(t), t);
  opens('day-before', dayBeforeRouteText({ customerName: 'Nancy', customerTitle: 'Ms.', ...route }));
  opens('day-before update', dayBeforeUpdateText({ customerName: 'Nancy', customerTitle: 'Ms.', ...route }));
  opens('running late', customerUpdateDraft({ customerName: 'Nancy', customerTitle: 'Ms.', forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text);
  opens('day-after check-in', dayAfterText({ customerName: 'Nancy', customerTitle: 'Ms.', driverFirstName: 'Lowell' }));
  opens('follow-up queue text', queueFollowUpText({ order: nancy, deliveredByName: 'Lowell Reed', actor: 'BRAY' }));
  for (const v of acknowledgmentVariants(nancy, 'OPERATOR')) opens('ACK ' + v.id, v.text);
  opens('review permission ask', permissionText({ order: nancy, actor: 'BRAY' }));
  opens('old comms day-before', dayBeforeText(nancy));
  opens('a stored Mr.: "Hey Mr. Cassius,"', dayBeforeRouteText({ customerName: 'Cassius', customerTitle: 'Mr.', ...route }), 'Hey Mr. Cassius, ');
  opens('no title stored: "Hey Nancy," (no guessed title)', dayBeforeRouteText({ customerName: 'Nancy', ...route }), 'Hey Nancy, ');
  opens('a surname still opens "Hi Mr. Du Pienaar,"', dayBeforeRouteText({ customerName: NICO, ...route }), 'Hi Mr. Du Pienaar, ');
  eq('a completely empty name still drafts nothing', [dayBeforeRouteText({ customerName: '', ...route }), acknowledgmentVariants({ id: 'o4', customer_name: '' }, 'OPERATOR').length], [null, 0]);
}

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
  dayBeforeRouteText({ customerName: 'Mark Webb', ...route }),
  "Hi Mr. Webb, this is Bray with High School Firewood. Lowell is scheduled to deliver your firewood " +
  "tomorrow, and we expect to arrive between 8:00 AM and 2:00 PM. Lowell will text you a more exact " +
  "arrival time tomorrow before heading your way. If you need a narrower time, let me know and I'll " +
  "do my best to make it work. Thanks for choosing us!");

console.log('\n== 4. the Driver texts never block a driver: a plain greeting and a flag ==');
{
  const M = HSF.MESSAGES;
  const eta = M.preArrival({ partOfDay: 'MORNING', title: '', name: NICO, driver: 'Lowell', eta: '9:05 AM' });
  checkText('driver ETA', eta);
  ok('  starts "Good morning, Mr. Du Pienaar."', eta.indexOf('Good morning, Mr. Du Pienaar.') === 0, eta);
  const etaCassius = M.preArrival({ partOfDay: 'MORNING', title: '', name: 'Cassius', driver: 'Lowell', eta: '9:05 AM' });
  ok('driver ETA with no last name: a neutral greeting, still sendable', etaCassius.indexOf('Good morning. This is Lowell') === 0, etaCassius);
  ok('  never the first name', !/Cassius/.test(etaCassius), etaCassius);
  for (const k of ['absentEnough', 'absentNotEnough']) {
    const t = M[k]({ partOfDay: 'AFTERNOON', title: '', name: NICO });
    checkText('driver ' + k, t);
    const c = M[k]({ partOfDay: 'AFTERNOON', title: '', name: 'Cassius' });
    ok('driver ' + k + ' with no last name: neutral', c.indexOf('Good afternoon. I stopped by') === 0 && !/Cassius/.test(c), c);
  }
  checkText('driver thank-you draft', M.thankYouDraft({ title: '', name: NICO }));
  checkText('driver review link draft', M.reviewLinkDraft({ title: '', name: NICO, link: 'https://x' }));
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
