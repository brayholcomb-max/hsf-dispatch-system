/* WHAT THE CUSTOMER IS TOLD, FROM ORDER TO FOLLOW-UP (5.0H.83, Phase 12).
 *
 * Four texts reach a customer, and each makes a promise somebody has to keep:
 *
 *   ACKNOWLEDGEMENT  Lyle, when the order arrives. The owner's wording, word for
 *                    word, promises delivery details "the day before your
 *                    order" and nothing more.
 *   DAY-BEFORE       Lyle, the day before, in his own style (2026-10-16): what they
 *                    are getting, the total they owe, the driver, a general window,
 *                    and that the driver texts the precise time when he leaves (never "the barn", owner 2026-10-18). It used to say "I'll send you a more
 *                    precise arrival time tomorrow", signed by Lyle; the precise
 *                    time is texted from the DRIVER's phone, so that was a
 *                    promise in the wrong name. And "tomorrow" was said even
 *                    when the delivery was not tomorrow.
 *   DAY-OF ETA       The driver, before driving. No test read its wording.
 *   FOLLOW-UP        Bray, about a day after COMPLETE (the clock itself is held
 *                    by follow-up.test.mjs).
 *
 * Across all four: Mr. + the customer's LAST name (owner rule 2026-09-25, superseding the
 * first-name greeting; see customer-name.test.mjs), the right sender, the right
 * driver, stacking wording only when stacked, no review request that could be
 * false, no payment language that could be false, no em dash in anything Lyle
 * sends. No server: these are the templates themselves.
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

const { acknowledgmentText, acknowledgmentVariants, acknowledgmentCopyProblems } =
  await import('../../functions/_lib/acknowledgment.mjs');
const { dayBeforeRouteText } = await import('../../functions/_lib/day-before.mjs');
const { followUpText } = await import('../../functions/_lib/customer-follow-up.mjs');

const REVIEW = /\b(review|google|stars?|rate us|rating)\b/i;
const PAYMENT = /\b(paid|payment|pay|venmo|zelle|cash|owe|balance|invoice|receipt|\$\d)/i;
const EM_DASH = /—/;

console.log('\n== 1. the confirmation is the owner\'s wording, word for word (owner 2026-10-12: ONE version, thanks at both ends) ==');
{
  const order = { customer_name: 'ZZ Test Customer', title: 'Mr.', time_commitment: 'between 9 and 11' };   /* a time is promised */
  const text = acknowledgmentText({ ...order, ack_ctx: { package_words: 'a Junior' } }, { actor: 'OPERATOR' });
  eq('Lyle, the one confirmation', text,
    'Hi Mr. Customer, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. ' +
    'Thanks again for choosing High School Firewood!');
  eq('the approved wording passes its own forbidden-words check', acknowledgmentCopyProblems(text).length, 0);
  ok('a named day is still refused', acknowledgmentCopyProblems('We will text you the day before Saturday.').length > 0);
  for (const w of ['stacked', 'unstacked', 'dumped', 'a closer time']) {
    ok('"' + w + '" is refused', acknowledgmentCopyProblems('Thank you for your order of a Junior, ' + w + '.').length > 0);
  }
  /* with NO time promised the one text also asks the earliest and latest, before the final thanks */
  const noTime = acknowledgmentText({ customer_name: 'ZZ Test Customer', title: 'Mr.', requested_date: '2026-10-10', ack_ctx: { package_words: 'a Junior' } }, { actor: 'OPERATOR' });
  eq('no time promised: the confirmation asks for one (and names the day)', noTime,
    'Hi Mr. Customer, this is Lyle with High School Firewood. Thank you so much for your order of a Junior! ' +
    'Your delivery is on Saturday, October 10. ' +
    'We\'ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of. ' +
    'What\'s the earliest and latest time that works for you? Thanks again for choosing High School Firewood!');
  eq('  the question passes the forbidden-words check (it asks, it promises nothing)', acknowledgmentCopyProblems(noTime).length, 0);
  eq('  and a day named OUTSIDE the approved sentences is still refused', acknowledgmentCopyProblems(noTime + ' See you Saturday.').length > 0, true);
  /* The day, once, in the one sanctioned sentence (owner 10/17; walkthrough 2026-10-22, finding 14), and never a time. */
  eq('  it names the delivery day exactly once, and no time window', (noTime.match(/saturday/gi) || []).length === 1 && !/between \d/.test(noTime), true);
  eq('there is exactly one confirmation draft', acknowledgmentVariants(order, 'OPERATOR').length, 1);
  for (const v of acknowledgmentVariants(order, 'OPERATOR')) {
    ok(v.id + ': no review language', !REVIEW.test(v.text), v.text);
    ok(v.id + ': no payment language but the cash line, on its own line', !PAYMENT.test(noZ(v.text)) && v.text.includes('\n\n' + ZELLE_LINE_T + '\n\n'), v.text);
    ok(v.id + ': no em dash', !EM_DASH.test(v.text));
    ok(v.id + ': thanks at the start AND at the end', /Thank you so much for your order/.test(v.text) && /Thanks again for choosing High School Firewood!$/.test(v.text) && /Thank you so much for your order/.test(noZ(v.text)), v.text);
    eq(v.id + ': passes the forbidden-words check', acknowledgmentCopyProblems(v.text).length, 0);
  }
}

console.log('\n== 2. day-before: Lyle\'s style (owner 2026-10-16): what they get, what they owe, who, when ==');
{
  /* owner rule 2026-10-06: Mr. is recorded, so "Mr. Customer". */
  const base = { customerName: 'ZZ Test Customer', customerTitle: 'Mr.', driverFirstName: 'Sam', rangeStart: 540, rangeEnd: 630, actor: 'OPERATOR',
    what: '3 Juniors', totalCents: 88500 };
  const t = dayBeforeRouteText({ ...base, when: 'tomorrow' });
  ok('greets the customer as Mr. + last name', t.startsWith('Hi Mr. Customer, '), t.slice(0, 20));
  ok('signed by Lyle', /this is Lyle with High School Firewood\./.test(t), t);
  ok('says what they are getting and when', /We're looking forward to delivering your 3 Juniors tomorrow, /.test(t), t);
  ok('says again what they owe, once, in the owner\'s words', /, for a total of \$885\. /.test(t) && (t.match(/\$/g) || []).length === 1, t);
  ok('names the assigned driver and gives a general window', /Sam will be your driver, arriving between 9:00 AM and 10:30 AM, /.test(t), t);
  ok('says the DRIVER texts the precise time when he leaves (never "the barn", owner 2026-10-18)', /and he'll text you an updated arrival time when he leaves with your order\./.test(t), t);
  ok('says it could change, then thanks them', /This could change, and we'll let you know if it does\. Thank you!$/.test(noZ(t)), t);
  ok('no longer promises a text in Lyle\'s name', !/I[’']ll send you/.test(t), t);
  ok('no review language', !REVIEW.test(t));
  /* The total is the one payment fact this text carries on purpose (owner 2026-10-16); nothing else about paying. */
  ok('no payment language beyond the total and the cash line', !PAYMENT.test(noZ(t).replace(/, for a total of \$[\d,]+(\.\d\d)?/, '')) && t.includes('\n\n' + ZELLE_LINE_T + '\n\n'), t);
  ok('no em dash', !EM_DASH.test(t));
  ok('names how nothing is loaded (no stacked / dumped)', !/\bstack|\bdump/i.test(t), t);

  const later = dayBeforeRouteText({ ...base, when: 'on Saturday, September 19' });
  ok('when the delivery is not tomorrow, it never says tomorrow', !/tomorrow/.test(later), later);
  ok('  it says that day', /delivering your 3 Juniors on Saturday, September 19, for a total/.test(later), later);
  const noDriver = dayBeforeRouteText({ ...base, driverFirstName: null, when: 'tomorrow' });
  /* Every HSF driver is a guy (owner 10/16): "he'll", even with no first name on the card. */
  ok('with no driver name, the sentence still starts with a capital, names no one, and says he', /\. Your driver will arrive between 9:00 AM and 10:30 AM, and he'll text you an updated arrival time when he leaves with your order/.test(noDriver), noDriver);
  const free = dayBeforeRouteText({ ...base, totalCents: 0, when: 'tomorrow' });
  ok('a $0 delivery (a make-good) is never "a total of $0"', !/\$/.test(free) && !/total/.test(free), free);
  const unknown = dayBeforeRouteText({ ...base, totalCents: null, what: null, when: 'tomorrow' });
  ok('an unknown package and price: "your firewood", and no total', /delivering your firewood tomorrow\. Sam will be/.test(unknown), unknown);
}

console.log('\n== 3. the day-of ETA, from the driver\'s phone ==');
{
  const ctx = { console };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
  const HSF = ctx.HSF || (ctx.window && ctx.window.HSF);
  let preArrival = null;
  for (const k of Object.keys(HSF || {})) {
    if (HSF[k] && typeof HSF[k] === 'object' && typeof HSF[k].preArrival === 'function') preArrival = HSF[k].preArrival;
  }
  ok('the day-of ETA template exists', typeof preArrival === 'function');
  if (preArrival) {
    /* A RECORDED title: the title + the surname. With none recorded the Driver greets by first name (hotfix-driver-title-1). */
    const t = preArrival({ partOfDay: 'Morning', title: 'Mr.', name: 'ZZ Test Customer', driver: 'Sam', eta: '10:15 AM' });
    ok('greets the customer as Mr. + last name', /^Good morning, Mr\. Customer\./.test(t), t);
    const tNo = preArrival({ partOfDay: 'Morning', title: '', name: 'ZZ Test Customer', driver: 'Sam', eta: '10:15 AM' });
    ok('with NO recorded title it greets by first name, never a guessed Mr.', /^Good morning, ZZ\. This is Sam/.test(tNo) && !/Mr\./.test(tNo), tNo);
    ok('signed by the driver, not Lyle', /This is Sam with High School Firewood\./.test(t) && !/Lyle/.test(t), t);
    ok('says they are headed there now with a precise time', /headed your way now and expect to arrive around 10:15 AM\./.test(t), t);
    ok('no review language', !REVIEW.test(t));
    ok('no payment language', !PAYMENT.test(t));
  }
}

console.log('\n== 4. the day-after check-in, the day after COMPLETE ==');
{
  /* owner rule 2026-10-06: Mr. is recorded, so "Mr. Customer". */
  const order = { customer_name: 'ZZ Test Customer', title: 'Mr.' };
  const t = followUpText({ order, driverFirstName: 'Sam', stacked: true, actor: 'BRAY', deliveredDate: '2026-10-03', today: '2026-10-04' });
  ok('greets the customer as Mr. + last name', t.startsWith('Hi Mr. Customer, '), t.slice(0, 30));
  ok('signed by whoever is sending it (Bray here)', /this is Bray with High School Firewood\./.test(t), t);
  ok('asks about the stacking when it was stacked', /the firewood, the stacking, and your experience with Sam\?/.test(t), t);
  const dumped = followUpText({ order, driverFirstName: 'Sam', stacked: false, actor: 'BRAY', deliveredDate: '2026-10-03', today: '2026-10-04' });
  ok('never mentions stacking when it was not stacked', !/stacking/.test(dumped), dumped);
  ok('no review request', !REVIEW.test(t), t);
  ok('no payment language', !PAYMENT.test(t), t);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
