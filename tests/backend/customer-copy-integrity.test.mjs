/* OS1 FIELD LANE — NOTHING HSF HANDS A CUSTOMER PRESSURES THE REVIEW (owner correction, 2026-09-27).
 *
 * Google prohibits review gating and asking for specific review content. HSF's rule: check in the
 * day after, put right anything that went wrong, then offer an honest review opportunity to EVERY
 * customer eligible under the same neutral rule, and send the link only to somebody who wants it.
 * The internal driver bonus stays internal: it is paid from genuine reviews that name a driver on
 * their own, and no customer is ever asked to name anyone.
 *
 * WHAT THIS HOLDS, for every customer-facing template (Operator drafts and the Driver app's copy):
 *   no "mention", no request to name a driver, no stars, no "five-star", no rating pressure,
 *   no "good review" / "positive review", no em dash, and Mr. + last name where it greets;
 *   review texts carry no driver name at all;
 *   the Driver's own guidance never tells a driver to choose whom to ask by how happy they seemed.
 *
 *   node tests/backend/customer-copy-integrity.test.mjs     (pure: no server)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };

const { dayBeforeRouteText, dayBeforeUpdateText } = await import('../../functions/_lib/day-before.mjs');
const { customerUpdateDraft } = await import('../../functions/_lib/promise-risk.mjs');
const { followUpText: dayAfterText } = await import('../../functions/_lib/customer-follow-up.mjs');
const { acknowledgmentVariants } = await import('../../functions/_lib/acknowledgment.mjs');
const { reviewRequestText } = await import('../../functions/_lib/review-request.mjs');
const { thankYouText, serviceFollowUpText } = await import('../../functions/_lib/review-match.mjs');
const { dayBeforeText } = await import('../../functions/_lib/comms.mjs');
const { draftFor } = await import('../../functions/_lib/repeat-revenue.mjs');
const { customerFeeText, customerMessage } = await import('../../functions/_lib/long-distance.mjs');

const ctx = { console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const M = ctx.HSF.MESSAGES;

const NAME = 'Orrin Cedarby';
const order = { id: 'o1', customer_name: NAME };
const DRIVER = 'Lowell Reed';

/* Rating pressure and requested content, in any case. */
const PRESSURE = [
  [/\bmention/i, 'asks them to mention something'],
  [/\bstars?\b/i, 'talks about stars'],
  [/five[- ]?star|5[- ]?star/i, 'five-star'],
  [/\brating\b|\brate us\b/i, 'asks for a rating'],
  [/(good|great|positive|glowing|excellent) review/i, 'asks for a particular kind of review'],
  [/\bbonus\b/i, 'implies a driver bonus'],
  [/—/, 'em dash']
];
function clean(label, text) {
  ok(label + ': drafted', typeof text === 'string' && text.length > 0, text);
  if (typeof text !== 'string') return;
  for (const [re, what] of PRESSURE) ok(label + ': never ' + what, !re.test(text), text.slice(0, 160));
}
/* Review texts are about HSF, never a person: no driver name, no {driver} placeholder. */
function noDriver(label, text) {
  if (typeof text !== 'string') return;
  ok(label + ': names no driver', !/Lowell|Reed|\{\s*driver|\bdriver\b/i.test(text), text.slice(0, 160));
}

console.log('\n== the review texts: honest, neutral, about HSF ==');
const reviewTexts = {
  'review request': reviewRequestText(),
  'reviewer thank-you': thankYouText(NAME, 'BRAY'),
  'driver review question': ctx.HSF.MESSAGES.reviewRequest || ctx.HSF.reviewRequest,
  'driver review question (video)': M.reviewRequestVideo,
  'driver review link draft': M.reviewLinkDraft({ title: '', name: NAME, link: 'https://example.invalid/r' })
};
for (const [label, text] of Object.entries(reviewTexts)) { clean(label, text); noDriver(label, text); }
/* followup-seq-2 (Lyle 2026-10-21): his words, sent only after a happy answer; still no stars, no content asked for. */
ok('the review request is Lyle\'s text, and asks for nothing particular about the review',
   /would you leave us a quick review\? Thank you!\n\nhttps:\/\/g\.page\/[^\s]+$/.test(reviewTexts['review request']) &&
   !/five|star|good review|positive|mention/i.test(reviewTexts['review request']), reviewTexts['review request']);

console.log('\n== every other customer text ==');
const route = { driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 480, rangeEnd: 840, actor: 'BRAY' };
const others = {
  'day-before': dayBeforeRouteText({ customerName: NAME, ...route }),
  'day-before update': dayBeforeUpdateText({ customerName: NAME, ...route }),
  'running late': customerUpdateDraft({ customerName: NAME, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text,
  'day-after check-in': dayAfterText({ order, driverFirstName: 'Lowell', stacked: true, actor: 'BRAY', deliveredDate: '2026-10-03', today: '2026-10-04' }),
  'day-after check-in, dumped, driver unknown': dayAfterText({ order, actor: 'OPERATOR', deliveredDate: '2026-10-03', today: '2026-10-09' }),
  'service recovery': serviceFollowUpText(NAME, 'BRAY'),
  'old day-before': dayBeforeText(order),
  'reorder ask': draftFor({ customer_name: NAME, trigger_model: 'ANNIVERSARY' }, 'OPERATOR').text,
  'long-distance fee': customerFeeText({ surchargeCents: 3500, totalCents: 33000, customerName: NAME, actor: 'OPERATOR' }),
  'driver ETA': M.preArrival({ partOfDay: 'MORNING', title: '', name: NAME, driver: 'Lowell', eta: '9:05 AM' }),
  'driver not home (enough info)': M.absentEnough({ partOfDay: 'AFTERNOON', title: '', name: NAME }),
  'driver not home (not enough)': M.absentNotEnough({ partOfDay: 'AFTERNOON', title: '', name: NAME }),
  'driver thank-you draft': M.thankYouDraft({ title: '', name: NAME })
};
for (const v of acknowledgmentVariants(order, 'OPERATOR')) others['acknowledgment ' + v.id] = v.text;
for (const [label, text] of Object.entries(others)) clean(label, text);
/* The day-after check-in may name the driver who delivered (a fact about the delivery); it must
   not ask the customer to do anything with that name. */
ok('the check-in never asks for a review at all', !/review|google/i.test(others['day-after check-in']) && !/review|google/i.test(others['day-after check-in, dumped, driver unknown']),
   others['day-after check-in']);

console.log('\n== the long-distance fee text is greeted and signed, and the owner\'s words are kept ==');
{
  const t = others['long-distance fee'];
  /* owner rule 2026-10-06: no title recorded greets by the first name (no "Mr." default). */
  ok('greeted by the one helper (no title recorded: the first name)', /^Hi Orrin, this is Bray with High School Firewood\. /.test(t), t);
  ok('  the owner\'s sentence is unchanged inside it',
     t.endsWith(customerMessage({ surchargeCents: 3500, totalCents: 33000 })), t);
  /* owner rule 2026-10-05, first name only when no reliable title; matches live since 38ebb0a: a first name alone is greeted by that first name, with no title and no invented surname. */
  const firstOnly = customerFeeText({ surchargeCents: 3500, totalCents: 33000, customerName: 'Hazelmoor', actor: 'BRAY' });
  ok('  first name only: greeted by the first name, no title, no invented surname',
     /^Hi Hazelmoor, this is Bray with High School Firewood\. /.test(String(firstOnly)), firstOnly);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(firstOnly)), firstOnly);
  ok('  an empty name: no draft (CUSTOMER LAST NAME NEEDED)',
     customerFeeText({ surchargeCents: 3500, totalCents: 33000, customerName: '', actor: 'BRAY' }) === null &&
     customerFeeText({ surchargeCents: 3500, totalCents: 33000, customerName: null, actor: 'BRAY' }) === null);
  /* OS1 review L4: the MEASURE action (distance.js POST) handed back the bare owner sentence. */
  const dist = readFileSync(join(ROOT, 'functions/api/operator/distance.js'), 'utf8');
  ok('  every customer_message distance.js returns is customerFeeText, never the unaddressed sentence',
     (dist.match(/customer_message:\s*customerFeeText\(/g) || []).length === 2 && !/customer_message:\s*customerMessage\(/.test(dist));
}

console.log('\n== the thank-you to a customer who already reviewed (driver-flow-next-1, owner 2026-10-25) ==');
{
  const { SHARE_ASK_TEXT, HSF_WEBSITE, HSF_PUBLIC_PHONE } = await import('../../functions/_lib/referral-followup.mjs');
  const t = M.reviewedThankYou({ title: 'Mr.', name: NAME, topic: 'baseball season.' });
  clean('already-reviewed thank-you', t);
  noDriver('already-reviewed thank-you', t);
  ok('  greets Mr. + last name and thanks them for the review', /^Thank you, Mr\. Cedarby! /.test(t) && /Thank you for leaving us a review\./.test(t), t);
  ok('  the website and the HSF phone, each on its own line', t.split('\n\n').indexOf(HSF_WEBSITE) !== -1 && t.split('\n\n').indexOf(HSF_PUBLIC_PHONE) !== -1, t);
  ok('  the sharing words are Lyle\'s step-3 words (SHARE_ASK_TEXT)', /If you have a friend or neighbor who could use some/.test(SHARE_ASK_TEXT) &&
     /we'd be grateful if you passed along our info/.test(SHARE_ASK_TEXT) && /If you have a friend or neighbor who could use some firewood, we'd be grateful if you passed along our info:/.test(t), t);
  ok('  a blank line between every line (pastes clean)', t.split('\n').every((l, i, a) => i % 2 === 1 ? l === '' : l.trim() !== '') && t.split('\n').length >= 11, t);
  ok('  nothing about who sent them, no driver, no discount, no "barn"', !/sent you|mention|discount|barn|\bdriver\b/i.test(t), t);
  ok('  the conversation topic, when said, is one line', /\n\nI enjoyed talking with you about baseball season\.\n\n/.test(t), t);
  ok('  no topic, no topic line', !/enjoyed talking/.test(M.reviewedThankYou({ title: '', name: NAME })));
  ok('  the referral question is the owner\'s', M.referralAskReviewed === 'Thank you so much for the review you left us! Do you know anyone else who could use firewood this winter?');
}

console.log('\n== the Driver\'s own guidance never gates the ask on mood ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const sop = readFileSync(join(ROOT, 'sop-data.js'), 'utf8');
  for (const [f, src] of [['app.js', app], ['sop-data.js', sop]]) {
    ok(f + ': no "did not have a five-star experience, do not ask"', !/five-star experience/i.test(src));
    ok(f + ': no "went badly enough that asking would be inappropriate"', !/went badly enough/i.test(src));
    ok(f + ': no bonus "after the qualifying five-star review"', !/qualifying five-star review/i.test(src));
  }
  ok('the Driver is told to ask everyone the same way', /ask everyone the same way/i.test(app));
  ok('  and never to ask for stars or to be mentioned', /Never ask for stars or for them to/.test(app) && /mention you\./.test(app));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
