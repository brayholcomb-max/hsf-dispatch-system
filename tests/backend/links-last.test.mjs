/* LINKS LAST, LINES APART (links-last-1, owner 2026-10-31).
 *
 * "When we're sending the link to the customer, it's always at the bottom. It comes off as separate text for them to
 * click on, not as a link in the middle." And: "When they press Text the Customer, it needs to come off with proper
 * spacing and not all bunched together."
 *
 * So every customer text that carries a link (the Google review link or highschoolfirewood.com) ends with that link
 * alone on its own last line, after a blank line, and appears nowhere else in the text. Every multi-line customer text
 * puts one blank line between lines (a lone newline is bunching waiting to happen). Covered: the Driver app's own texts
 * (sop-data.js and the thank-you built in app.js) and the Operator's (review ask, review link, share ask, referral lead).
 * referral-any-1 (owner 2026-10-31) adds the thank-you that carries HSF's info after a yes to referring friends.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0, fail = 0;
const ok = (name, cond, info) => {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : '')); }
};

const LINK = /(https?:\/\/\S+|highschoolfirewood\.com\S*)/g;
function linkLast(name, text) {
  const t = String(text || '');
  const lines = t.split('\n\n');
  const last = lines[lines.length - 1];
  const links = t.match(LINK) || [];
  ok(name + ': the link is alone on the last line', links.length === 1 && last === links[0] && lines.length > 1, t);
  ok(name + ': lines are a blank line apart, never bunched', !/[^\n]\n[^\n]/.test(t) && !/\n{3,}/.test(t), t);
}
function spaced(name, text) {
  const t = String(text || '');
  ok(name + ': lines are a blank line apart', t.indexOf('\n\n') !== -1 && !/[^\n]\n[^\n]/.test(t) && !/\n{3,}/.test(t), t);
}

/* ---- the Driver app's messages (sop-data.js runs in the browser; give it a window) ---- */
const sandbox = { console };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), sandbox);
const M = (sandbox.HSF || sandbox.SOP).MESSAGES;

linkLast('Driver: the referral note', M.referralNote({ title: '', name: 'Nancy Mallingham' }));
linkLast('Driver: the thank-you for a customer who already reviewed', M.reviewedThankYou({ name: 'Brent Stansworth', topic: 'his dog' }));
linkLast('Driver: the review link draft', M.reviewLinkDraft({ name: 'Tim Dallingham', link: 'https://g.page/r/CfjM3MezTkQxEBM/review' }));
spaced('Driver: nobody home, enough to place it', M.absentEnough({ partOfDay: 'MORNING', name: 'Tim Dallingham' }));
spaced('Driver: nobody home, not enough to place it', M.absentNotEnough({ partOfDay: 'MORNING', name: 'Tim Dallingham' }));
spaced('Driver: the on-my-way text', M.preArrival({ partOfDay: 'MORNING', name: 'Tim Dallingham', driver: 'Conrad', eta: '10:15 AM', pays: false }));

/* ---- the thank-you built in app.js (composeThankYou): its link is pushed last and the parts join a blank line apart */
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const start = app.indexOf('function composeThankYou(s)');
const body = app.slice(start, app.indexOf('function renderStepComplete', start));
ok('Driver: the thank-you joins its lines a blank line apart', /return parts\.join\('\\n\\n'\);/.test(body) && !/parts\.join\(' '\)/.test(body), body.slice(-200));
const linkPush = body.lastIndexOf('parts.push(settings.reviewLink)');
ok('Driver: the review link is the last thing pushed, on its own line', linkPush !== -1 &&
  !/parts\.push\(/.test(body.slice(linkPush + 'parts.push(settings.reviewLink)'.length)) &&
  !/parts\.push\([^)]*\+\s*settings\.reviewLink/.test(body), body);

/* ---- referral-any-1 (owner 2026-10-31): the thank-you with our info, when they said yes to referring friends ----
 * "Hey, did you ask for a review or a referral?" A customer who said yes (with or without a review) gets HSF's info
 * in the thank-you, on by default. Run the real composeThankYou from app.js with the stop's state stubbed.
 * The order chosen: our info (sentence, phone, website on its own line) goes BEFORE the review sentence, so when both
 * appear the review link (the one thing to tap) is alone on the very last line, the website alone on its own line
 * just above the review sentence, never mid-sentence. */
const REVIEW_LINK = 'https://g.page/r/CfjM3MezTkQxEBM/review';
function thankYou({ include = false, detail = '', unpaid = false, topic = '' } = {}) {
  const ctx = {
    SOP: sandbox.HSF || sandbox.SOP, settings: { reviewLink: REVIEW_LINK },
    rdReviewedThanks: () => false, rdReferralIncluded: () => include, paymentDue: () => unpaid,
    /* pay-later-1: what the unpaid thank-you reads (the driver's name, the amount, the stop's payment state). */
    serverOnlyDone: () => false, stopDueCents: () => 29500, isPayLater: () => false, payLinkMethods: () => ['ZELLE'],
    rdDriverFirst: () => 'Ansel', laterTripFollows: () => false
  };
  vm.createContext(ctx);
  vm.runInContext(body + '\nthis.composeThankYou = composeThankYou;', ctx);
  return ctx.composeThankYou({ title: 'Mr.', name: 'Jared Mullingham', flow: { present: true },
    result: { conversationTopic: topic, reviewDetail: detail, payMethod: unpaid ? 'UNPAID' : 'CASH' } });
}
const sharePhone = '(404) 698-1463';
{
  const t = thankYou({ include: true });
  linkLast('Driver: the thank-you with our info (said yes to a referral, no review link)', t);
  const L = t.split('\n\n');
  ok('  our info: the reviewed thank-you\'s sentence, the phone, then the website last', L.slice(-3).join('|') ===
    'If you have a friend or neighbor who could use some firewood, we\'d be grateful if you passed along our info:|' + sharePhone + '|highschoolfirewood.com', L);
  ok('  nothing about the driver, no discount', !/discount|% off|Ansel|tell them/i.test(t), t);
  const t2 = thankYou({ include: true, unpaid: true, topic: 'his dog' });
  linkLast('Driver: the thank-you with our info and the payment ask (pay-later-1)', t2);
  ok('  the payment ask (cash first at the door) comes before our info, so the website stays last', t2.indexOf('How would you like to pay? We prefer cash') !== -1 &&
    t2.indexOf('How would you like to pay?') < t2.indexOf(sharePhone) && /this is Ansel with High School Firewood\./.test(t2), t2);
}
{
  const t = thankYou({ include: true, detail: 'NEEDS_LINK' });
  const L = t.split('\n\n');
  ok('Driver: our info AND the review link: the review link alone on the very last line', L[L.length - 1] === REVIEW_LINK && t.indexOf(REVIEW_LINK) === t.length - REVIEW_LINK.length, t);
  ok('  the website alone on its own line, once, just above the review sentence', L[L.length - 3] === 'highschoolfirewood.com' &&
    L.filter((x) => /highschoolfirewood\.com/.test(x)).length === 1 && L[L.length - 2] === 'Thank you for being willing to leave a review. Here is the link:', L);
  ok('  lines are a blank line apart, never bunched', !/[^\n]\n[^\n]/.test(t) && !/\n{3,}/.test(t), t);
  ok('  the phone once, on its own line', L.filter((x) => x === sharePhone).length === 1 && t.split(sharePhone).length === 2, L);
}
{
  const off = thankYou({ include: false });
  ok('Driver: our info turned off (or never said yes): no phone, no website', off.indexOf(sharePhone) === -1 && !/highschoolfirewood\.com/.test(off), off);
  const offLink = thankYou({ include: false, detail: 'NEEDS_LINK' });
  linkLast('Driver: the thank-you with only the review link, unchanged', offLink);
}
ok('Driver: one source for our info (the reviewed thank-you uses the same lines)', typeof M.referralShareLines === 'function' &&
  M.reviewedThankYou({ name: 'Brent Stansworth' }).endsWith(M.referralShareLines().join('\n\n')));

/* ---- the Operator's texts ---- */
const { reviewRequestText } = await import('../../functions/_lib/review-request.mjs');
const { reviewLinkText } = await import('../../functions/_lib/money-texts.mjs');
const { shareAskText, leadText } = await import('../../functions/_lib/referral-followup.mjs');
linkLast('Operator: the review ask', reviewRequestText());
linkLast('Operator: the review link text', reviewLinkText());
linkLast('Operator: the share ask', shareAskText({ customer_name: 'Nancy Fields' }, null));
linkLast('Operator: the referral lead text', leadText({ leadName: 'Sarah Jones', referrerName: 'Nancy Fields' }));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
