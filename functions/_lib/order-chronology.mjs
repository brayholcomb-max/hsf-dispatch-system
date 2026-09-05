/* THE ORDER HARLAN THINKS ABOUT THE DAY IN (5.0H.59, Phase 1).

   TWO DEFECTS, ONE FILE, because they are the same mistake seen twice: the
   screen was showing the database's answer instead of the business's.

   ONE — THE LIST WAS IN DATA-ENTRY ORDER. `ORDER BY o.created_at DESC`. A
   delivery promised for tomorrow morning sat below an order typed in five
   minutes ago for three weeks' time. Nobody plans a Saturday by remembering
   which order was typed last, and the screen is read top to bottom by somebody
   asking "what is coming".

   So ACTIVE work reads as a day reads: earliest delivery at the top, latest at
   the bottom. Within one day, the customers who were promised a time come
   first in the order those promises fall due, and the flexible ones follow —
   because a promise is a constraint and a preference is not, and the eye
   should land on the constraints.

   COMPLETED work keeps newest-first. History is read backwards from now; that
   was never the defect.

   TWO — A ROW COULD SAY BOTH THINGS AT ONCE. `orderRowCard` had two
   consecutive `if` blocks, not an if/else:

       if (o.time_window)     ... 'preferred — nice to hit, nothing promised'
       if (o.time_commitment) ... 'PROMISED 5:00am-10:00am'

   That was defensible when `time_window` held MORNING or AFTERNOON and
   `time_commitment` held a real interval — two different kinds of fact. Then
   5.0H.57A made the form write the SAME clock sentence into both fields, on
   purpose, so the card and the planner could not disagree. Nobody revisited
   the renderer. From that day every windowed order rendered one line reading

       5:00am-10:00am preferred — nice to hit, nothing promised   PROMISED 5:00am-10:00am

   which is a screen arguing with itself about the same six words.

   THE FIX IS A SINGLE RESOLVED STATE, computed once here and printed by the
   card. The database may keep both columns — history needs them — but there is
   exactly one thing a person is told, and it is mutually exclusive by
   construction rather than by everyone remembering to write `else`. */

import { commitmentInterval, parseCommitment } from './commitments.mjs';

/* HSF has always meant this by "the day this is for", and it was written down
   in migration 0018 as a convention without ever becoming a function. */
export const effectiveDate = (o) =>
  (o && (o.planned_date || o.requested_date)) || null;

/* ---------------------------------------------------------------------------
   THE ONE TIMING STATE
   --------------------------------------------------------------------------- */

export const TIMING_STATES = ['PROMISE', 'PREFERENCE', 'NONE'];

/* A promise outranks a preference, and there is never both.

   `time_commitment` is the field the optimizer, the approval preflight and the
   mid-day repair all read, so if it holds anything the planner is honouring,
   this is a promise and saying otherwise on the card would be false.

   `time_window` is only a preference when it holds something the planner does
   NOT enforce — the old MORNING/AFTERNOON/EVENING words. When it holds the
   same clock sentence as the commitment, which is what the form writes today,
   it is not a second fact and is not mentioned twice. */
export function timingState(o) {
  const commitment = String((o && o.time_commitment) || '').trim();
  const window = String((o && o.time_window) || '').trim();

  if (commitment) {
    return {
      state: 'PROMISE',
      words: 'PROMISED ' + commitment,
      detail: commitment,
      promised: true,
      /* The single line a card prints. Never accompanied by anything that
         contradicts it. */
      says: 'PROMISED ' + commitment
    };
  }

  if (window) {
    /* Two windows that say the same thing are one fact. If a preference is
       literally the commitment text, it has already been handled above; what
       reaches here is genuinely soft — a word, or a sentence the planner does
       not enforce. */
    const parsed = parseCommitment(window);
    const soft = !parsed || parsed.kind === 'PREFERENCE' || parsed.kind === 'UNKNOWN' ||
                 parsed.kind === 'NONE';
    if (soft) {
      const word = parsed && parsed.preferred ? parsed.preferred : window.toUpperCase();
      return {
        state: 'PREFERENCE', words: 'PREFERRED ' + word + ' · NOT PROMISED',
        detail: window, promised: false,
        says: 'PREFERRED ' + word + ' · NOT PROMISED'
      };
    }
    /* A real interval sitting only in time_window is a promise the planner
       would honour. Calling it "nothing promised" is exactly the lie this
       function exists to stop. */
    return {
      state: 'PROMISE', words: 'PROMISED ' + window, detail: window, promised: true,
      says: 'PROMISED ' + window
    };
  }

  return {
    state: 'NONE', words: 'FLEXIBLE · NOTHING PROMISED', detail: null, promised: false,
    says: 'FLEXIBLE · NOTHING PROMISED'
  };
}

/* ---------------------------------------------------------------------------
   THE ORDER OF THE DAY
   --------------------------------------------------------------------------- */

/* When the promise starts, in minutes from midnight, or null for anything with
   no enforced time. `commitmentInterval` is the same function the solver uses,
   so the screen sorts by the constraint the route is actually built around. */
export function promiseStartMinutes(o) {
  const c = commitmentInterval((o && o.time_commitment) || (o && o.time_window) || '');
  if (!c || !Array.isArray(c.intervals) || !c.intervals.length) return null;
  return c.intervals.reduce((n, iv) => Math.min(n, iv.start), Infinity);
}

const dateKey = (o) => {
  const d = effectiveDate(o);
  /* An order with no date at all is genuinely not scheduled, and it belongs
     after everything that is. Sorting it to the top under an empty string —
     which is what a naive string compare does — would put the least certain
     work above tomorrow's promises. */
  return d ? String(d) : '9999-12-31';
};

/* EARLIER WORK ABOVE LATER WORK.

     1. the day it is for, ascending
     2. within a day, a promised time before an unpromised one
     3. among promises, the earliest first
     4. a stable, deterministic tie-break so two identical rows never swap
        places between two paints of the same data */
export function compareForActive(a, b) {
  const da = dateKey(a), db = dateKey(b);
  if (da !== db) return da < db ? -1 : 1;

  const pa = promiseStartMinutes(a), pb = promiseStartMinutes(b);
  const aHas = pa !== null, bHas = pb !== null;
  if (aHas !== bHas) return aHas ? -1 : 1;
  if (aHas && bHas && pa !== pb) return pa - pb;

  const na = String((a && a.customer_name) || '').toLowerCase();
  const nb = String((b && b.customer_name) || '').toLowerCase();
  if (na !== nb) return na < nb ? -1 : 1;
  const ia = String((a && a.id) || ''), ib = String((b && b.id) || '');
  return ia < ib ? -1 : (ia > ib ? 1 : 0);
}

/* History reads backwards from now, which was never the defect. */
export function compareForHistory(a, b) {
  const ca = String((a && a.created_at) || ''), cb = String((b && b.created_at) || '');
  if (ca !== cb) return ca > cb ? -1 : 1;
  const ia = String((a && a.id) || ''), ib = String((b && b.id) || '');
  return ia < ib ? -1 : (ia > ib ? 1 : 0);
}

export const sortForActive = (rows) => (rows || []).slice().sort(compareForActive);
export const sortForHistory = (rows) => (rows || []).slice().sort(compareForHistory);
