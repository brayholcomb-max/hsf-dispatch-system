/* NOTHING URGENT MAY FALL OFF THE BOTTOM OF TODAY (5.0H.70).

   TODAY caps each band and reports the rest as a count. That cap is correct —
   a list of two hundred cards is the same as no list, and on a real iPhone it
   is a stuttering scroll and a tab the OS can drop.

   But a cap is only safe if what it drops is always the LEAST urgent thing.
   The banding relies on `needs` being severity-sorted BEFORE the slice, and
   that ordering is one line, twenty lines away from the slice that depends on
   it. Nothing asserted the relationship. Move the sort, add a band, or filter
   before sorting, and a CRITICAL money problem silently becomes a number in
   `needs_more` while forty WARNs occupy the screen.

   THE CAP WAS AUDITED THIS PASS AND IS SOUND. This file exists so it stays
   sound — the invariant is now stated somewhere a test can fail on.

   No database, no server: this is about an ordering rule, and a rule is best
   tested as a rule.
*/

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = readFileSync(join(ROOT, 'functions/api/operator/today.js'), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* The real ordering, read out of the source rather than restated here, so this
   cannot drift into testing a copy of the rule instead of the rule. */
const RANK = (() => {
  const m = SRC.match(/const SEVERITY_RANK = \{([^}]+)\}/);
  const out = {};
  for (const part of m[1].split(',')) {
    const [k, v] = part.split(':').map((s) => s.trim());
    if (k) out[k] = Number(v);
  }
  return out;
})();

const LIMIT = Number((SRC.match(/const LIMIT = (\d+)/) || [])[1]);
const APPROVAL_LIMIT = Number((SRC.match(/const APPROVAL_LIMIT = (\d+)/) || [])[1]);
const REMINDER_LIMIT = Number((SRC.match(/const REMINDER_LIMIT = (\d+)/) || [])[1]);

console.log('\n== the ordering the cap depends on ==');
{
  eq('CRITICAL is the worst severity', RANK.CRITICAL, 0);
  ok('  and INFO the least', RANK.INFO === Math.max(...Object.values(RANK)), RANK);
  ok('the caps are real numbers', [LIMIT, APPROVAL_LIMIT, REMINDER_LIMIT].every(Number.isFinite),
     { LIMIT, APPROVAL_LIMIT, REMINDER_LIMIT });

  /* THE RELATIONSHIP THAT MATTERS: the severity sort must happen BEFORE the
     bands are filtered and sliced. If a later edit moves it, this fails. */
  const sortAt = SRC.indexOf('needs.sort((a, b) => (SEVERITY_RANK');
  const actionableAt = SRC.indexOf('const actionable = needs.filter');
  const sliceAt = SRC.indexOf('actionable.slice(0, LIMIT)');
  ok('the severity sort exists', sortAt !== -1);
  ok('  and runs BEFORE the actionable band is built',
     sortAt !== -1 && actionableAt !== -1 && sortAt < actionableAt, { sortAt, actionableAt });
  ok('  and before anything is sliced off',
     sortAt !== -1 && sliceAt !== -1 && sortAt < sliceAt, { sortAt, sliceAt });
}

console.log('\n== what the cap actually drops, on the worst shape ==');
{
  /* Reproduces the banding exactly: build in the order add() would, sort, band,
     slice. The CRITICAL is added LAST, which is where a money problem really
     does land — MONEY_UNPAID is raised well down the file. */
  const band = (needs) => {
    const sorted = [...needs].sort((a, b) =>
      (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9));
    const actionable = sorted.filter((n) => n.severity !== 'INFO');
    return { shown: actionable.slice(0, LIMIT),
             hidden: Math.max(0, actionable.length - LIMIT) };
  };

  const needs = [];
  for (let i = 0; i < LIMIT + 5; i++) needs.push({ severity: 'WARN', type: 'ROUTINE_' + i });
  needs.push({ severity: 'CRITICAL', type: 'MONEY_UNPAID' });
  needs.push({ severity: 'HARD', type: 'OBLIGATION_VERIFY_PAYMENT' });

  const { shown, hidden } = band(needs);
  eq('the screen is capped', shown.length, LIMIT);
  ok('  and the overflow is counted, not silent', hidden > 0, hidden);

  /* THE INVARIANT. */
  ok('a CRITICAL added last is still on the screen',
     shown.some((n) => n.type === 'MONEY_UNPAID'), shown.slice(0, 3));
  eq('  and it is first', shown[0].type, 'MONEY_UNPAID');
  ok('a HARD obligation is on the screen too',
     shown.some((n) => n.type === 'OBLIGATION_VERIFY_PAYMENT'), null);

  /* EVERYTHING DROPPED IS THE LEAST URGENT THING THERE IS. */
  const sorted = [...needs].sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9));
  const dropped = sorted.filter((n) => n.severity !== 'INFO').slice(LIMIT);
  const worstDropped = Math.min(...dropped.map((n) => RANK[n.severity] ?? 9));
  const bestShown = Math.max(...shown.map((n) => RANK[n.severity] ?? 9));
  ok('nothing dropped is more urgent than something shown',
     worstDropped >= bestShown, { worstDropped, bestShown });
  ok('  and nothing dropped is CRITICAL or HARD while a WARN is shown',
     dropped.every((n) => (RANK[n.severity] ?? 9) >= RANK.WARN),
     dropped.map((n) => n.severity).slice(0, 5));
}

console.log('\n== the overflow is reported per band, so nothing vanishes unannounced ==');
{
  for (const field of ['needs_more', 'needs_more_approvals', 'needs_more_reminders']) {
    ok('the response reports ' + field, new RegExp(field + ':').test(SRC), null);
  }
  ok('and the totals per band are reported', /needs_totals/.test(SRC), null);
  /* A STANDING REMINDER IS NEVER CAPPED — it is a fixed tiny set the owner
     needs daily, and capping it is what hid CHECK CUSTOMER TEXTS in 5.0H.2. */
  ok('standing reminders are never sliced',
     /\.concat\(standing\)/.test(SRC) && !/standing\.slice/.test(SRC), null);
}

console.log('\n== the badge counts decisions, not what fitted on the screen ==');
{
  /* The badge was once computed in the browser over the CAPPED list, so the
     screen said 27 while the endpoint said 58 about the same morning. */
  ok('the badge is decided on the server', /action_count/.test(SRC), null);
  ok('  and its basis is stated in words', /action_basis/.test(SRC), null);
  const badgeAt = SRC.indexOf('action_count');
  const shownAt = SRC.indexOf('const shown =');
  ok('  and it is not derived from the capped list',
     !/action_count[^\n]*shown\.length/.test(SRC), { badgeAt, shownAt });
}

/* WHAT MAY NEVER BE CUT (CL1).
 *
 * The cap is sound about severity, but some cards are not about severity at all: they are the
 * ones the screen exists for. A busy week pushed the day-after review past the forty-card cap in
 * a gate round, and with it went the only way into that Saturday's money. The set is small and
 * every member is bounded — promises by the day's stops, reviews by the thirty-day catch-up
 * window — so this cannot become "nothing is ever cut". */
{
  const m = SRC.match(/const NEVER_CUT = new Set\(\[([\s\S]*?)\]\)/);
  const members = m ? (m[1].match(/'([A-Z_]+)'/g) || []).map((x) => x.replace(/'/g, '')) : [];
  ok('the day-after review can never be cut off the bottom of TODAY',
     members.includes('OBLIGATION_DAY_REVIEW'), members);
  ok('  and the promise-at-risk card still cannot either',
     members.includes('PROMISE_AT_RISK'), members);
  /* Eleven since day-after-1 (fb954ea8): OBLIGATION_CUSTOMER_FOLLOW_UP, one card for the whole day-after category, which
     the owner wants always on TODAY. Every member is bounded, and RESCUE_LIMIT below still caps the rescue. A twelfth is a
     decision to make out loud, not a number to bump.
     The twelfth, made out loud (day close-out, owner 2026-10-12): CASH_HANDOVER, "Silas is back: cash he handed you?", Lyle's one
     money card. A driver in hand with cash Lyle has not taken is something TODAY must not hide behind a busy morning's forty-card
     cap. It is bounded by six cards in back-office.mjs (the drivers back in the last week), and RESCUE_LIMIT still caps the rescue. */
  /* The thirteenth, made out loud (on-time-1, owner 2026-11-06 "we need to make it so the drivers have to be more on time"):
     DRIVER_LATE_TO_BARN, a driver not at the barn by his told time, with the customers it puts past their windows. It is the
     card a not-left push opens, so a busy morning's cap must not hide it. Bounded: one per driver on the business day
     (barn-on-time.mjs barnWatch), and RESCUE_LIMIT still caps the rescue. Recorded here by maps-cost-1 when the combined
     head (split-order-1 + on-time-1 + maps-cost-1) was qualified, 2026-11-07; on-time-1 added it to NEVER_CUT. */
  /* The fourteenth (live-dispatch-1, ON_TIME_ROOT_CAUSE 11/7 fix #1): DRIVER_STALLED, a driver who has not moved on 20+
     minutes after his last stop. The two silent mid-route gaps of 11/7 made two of three customers late; the card is what
     catches them. Bounded: one per driver on the business day (stalled-drivers.mjs). */
  ok('  the set stays small enough to mean something', members.length <= 14, members.length);
  ok('  and the thirteenth is the one decided above', members.includes('DRIVER_LATE_TO_BARN'), members);
  ok('  and the twelfth is Lyle’s one cash card, bounded at six', members.includes('CASH_HANDOVER'), members);
  /* followups-card-1 (owner 2026-10-17): the day-after line left the list altogether. The follow-up texts are the top card
     of TODAY and NOW, drawn outside this capped list (RENDERED_ELSEWHERE), so nothing here can cut them; the set is eleven.
     Twelve again, made out loud (release-c-1): DRIVER_FIRST_ROUTES, Lyle's ride-along marker, which replaced the CRITICAL
     DRIVER_NOT_TRAINED and as a WARN fell off TODAY in the gate's crowded database. Bounded: one per new driver on the
     day's routes, only while the day has work for him. */
  ok('  and the day-after line is not a member: it is not in the capped list at all any more',
     !members.includes('OBLIGATION_CUSTOMER_FOLLOW_UP') && /RENDERED_ELSEWHERE = new Set\(\[[^\]]*'CUSTOMER_FOLLOW_UP'/.test(SRC), members);
  ok('  and every rescue is still bounded by a limit',
     /RESCUE_LIMIT\s*=\s*\d+/.test(SRC) && /\.slice\(0, RESCUE_LIMIT\)/.test(SRC), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
