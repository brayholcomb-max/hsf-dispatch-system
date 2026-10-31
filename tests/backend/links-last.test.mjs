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
