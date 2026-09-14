/* SATURDAY READY, OR SATURDAY NEEDS N THINGS, COUNTED TRUTHFULLY (5.0H.83, Phase 17).
 *
 * The preflight is the one card that tells Lyle whether Saturday can go. Its
 * count is the promise: N is the number of things a person still has to do
 * before the day is sendable, and READY means none.
 *
 * THE GAP THIS HOLDS SHUT. When a driver's hours question was open, the early
 * BLOCKED answer was skipped, and a true blocker (a customer nobody could take,
 * a promise the plan breaks) silently dropped out of the list. The card said
 * "Saturday needs 2 things" while three stood in the way.
 *
 * And the other direction: warnings (a truck size nobody measured, a phone
 * issue that is Bray's) never count, and historical cleanup never appears here
 * at all. Last week's unfinished paperwork does not stop this Saturday.
 *
 * Pure: preflightFrom is called directly. No server.
 */

const { preflightFrom } = await import('../../functions/_lib/saturday-preflight.mjs');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });

const DATE = '2031-09-20';
const assignment = (over = {}) => ({ driver_id: 'drv_a', driver_name: 'ZZ Driver A', starts_at_barn: '8:00 AM',
  finishes: '5:30 PM', paid_minutes: 570, loads: 2, reloads: 1, capacity_evidence: 'OBSERVED',
  stops: [], ...over });
const base = (over = {}) => ({ date: DATE, orders: 4, sales: 4, makeGoods: 0, availableDrivers: 1,
  plan: { assignments: [assignment()], unassigned: [], violations: [] },
  routes: 1, approvedRoutes: 0, availabilityRows: [], phoneExceptions: [], textsOwed: 0, ...over });

console.log('\n== an hours question AND a customer nobody can take ==');
{
  const p = preflightFrom(base({ plan: { assignments: [assignment()], unassigned: [{ order_id: 'o1' }], violations: [] } }));
  eq('it asks the hours question first', p.things && p.things[0].code, 'DRIVER_HOURS');
  ok('the blocker is one of the things, not hidden', (p.things || []).some((t) => t.code === 'UNASSIGNED' && t.blocker), p.things);
  eq('so the count is three (hours, the customer, send)', (p.things || []).length, 3);
  eq('and the headline says so', p.headline, 'Saturday needs 3 things.');
  ok('it is not called ready', p.state !== 'SENT');
}

console.log('\n== without the hours question, a blocker still blocks outright ==');
{
  const p = preflightFrom(base({
    plan: { assignments: [assignment({ paid_minutes: 240, finishes: '12:00 PM' })], unassigned: [{ order_id: 'o1' }], violations: [] } }));
  eq('BLOCKED', p.state, 'BLOCKED');
}

console.log('\n== warnings never count ==');
{
  const p = preflightFrom(base({
    plan: { assignments: [assignment({ paid_minutes: 240, finishes: '12:00 PM', capacity_evidence: 'ESTIMATED' })], unassigned: [], violations: [] },
    phoneExceptions: [{ headline: 'A phone has not checked in.' }] }));
  eq('only SEND_ROUTE is a thing', (p.things || []).map((t) => t.code).join(','), 'SEND_ROUTE');
  ok('the truck estimate is a warning', p.warnings.some((w) => w.code === 'CAPACITY_UNOBSERVED'));
  ok('the phone issue is a warning owned by Bray', p.warnings.some((w) => w.code === 'DRIVER_APP' && w.owner === 'BRAY'));
}

console.log('\n== sent, texts sent: READY, and nothing else to do ==');
{
  const p = preflightFrom(base({ approvedRoutes: 1, textsOwed: 0,
    plan: { assignments: [assignment({ paid_minutes: 240, finishes: '12:00 PM' })], unassigned: [], violations: [] } }));
  eq('SENT', p.state, 'SENT');
  eq('Saturday is ready tonight.', p.headline, 'Saturday is ready tonight.');
  eq('no things', (p.things || []).length, 0);
}

console.log('\n== historical cleanup is not a Saturday blocker ==');
{
  const src = (await import('node:fs')).readFileSync(new URL('../../functions/_lib/saturday-preflight.mjs', import.meta.url), 'utf8');
  ok('the preflight does not read historical closeout or money questions',
    !/HISTORICAL_CLOSEOUT|historicalQuestions|moneyNeeds|PAYMENT_UNKNOWN/.test(src));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
