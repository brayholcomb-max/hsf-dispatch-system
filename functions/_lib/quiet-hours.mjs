/* QUIET HOURS FOR CUSTOMER TEXTS (ops-fixes-1, Operator 5.0H.150.0; owner 2026-10-26).
 *
 * Lyle sent a day-after check-in at 6:09 AM by mistake: the queue offered TEXT at any hour. A follow-up, check-in,
 * reorder or money text is not offered as "send now" before SEND_FROM or after SEND_UNTIL, Georgia time. The row says
 * "Send after 8:00 AM" instead and the words stay copyable. Day-before texts and order confirmations are not covered:
 * they are time-bound promises with their own send-by rule.
 *
 * The server judges with its clock when it builds the list; every covered row also carries `send_window`, so a screen
 * left open across 8:00 AM (or 8:30 PM) re-judges with the phone's own Georgia clock. */

import { businessHHMM } from './business-date.mjs';

export const SEND_FROM = '08:00';
export const SEND_UNTIL = '20:30';
export const SEND_AFTER_WORDS = 'Send after 8:00 AM';

/* The queue types quiet hours cover: the day-after steps, the reorder asks and the money texts. */
export const QUIET_TYPES = new Set(['FOLLOW_UP', 'REVIEW_REQUEST', 'THANK_YOU', 'REFERRAL_ASK', 'REORDER', 'REORDER_FOLLOW_UP',
  'UNPAID_AFTER_DELIVERY', 'UNPAID_FOLLOW_UP', 'BALANCE_DUE', 'PAYMENT_THANKS', 'REVIEW_LINK',
  /* senior-remaining-1: what is left of a Senior, the day after a delivery. */
  'SENIOR_REMAINING']);

/* True when a customer text must wait: before 8:00 AM or after 8:30 PM in Georgia. 8:00 and 8:30 themselves are fine. */
export function isQuietHours(now = Date.now()) {
  const hhmm = businessHHMM(now);
  if (!hhmm) return false;
  return hhmm < SEND_FROM || hhmm > SEND_UNTIL;
}

export const sendWindow = () => ({ from: SEND_FROM, until: SEND_UNTIL, words: SEND_AFTER_WORDS });

/* HOW AN ENDPOINT JUDGES QUIET HOURS. Production (no test controls): always, by the server clock. Under test controls
   (the local gate, which runs at any hour) quiet hours are off unless a request states its clock with X-HSF-Test-Now,
   so a suite that taps TEXT at 11 PM tests the same thing it tests at noon, and the quiet-hours suite can pin 6:09 AM. */
export function quietOptions(env, request) {
  if (String((env && env.HSF_TEST_CONTROLS) || '') !== '1') return { quietHours: true };
  const h = request && request.headers ? request.headers.get('X-HSF-Test-Now') : null;
  const t = h ? Date.parse(h) : NaN;
  return Number.isFinite(t) ? { quietHours: true, now: t } : { quietHours: false };
}

/* The window a screen re-judges with (null when quiet hours are off for this request). */
export const sendWindowFor = (opts) => (opts && opts.quietHours ? sendWindow() : null);
