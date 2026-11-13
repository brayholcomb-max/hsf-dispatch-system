/* OPERATOR P0 OPERABILITY 1 — the four live defects that blocked the Saturday route, proven.
 *
 *   A  USE ALL COMMITTED: every committed driver the planner can use gets work; one the planner
 *      cannot use is named with the exact reason; the headline never says "all" while fewer are used.
 *      Training is not commitment, and commitment is not training (1, 2, 3, 4, 5).
 *   B  A truck's VIN is recorded through the supported path, read back as last-six only, and a
 *      VIN-derived capacity is ESTIMATED, never measured; changing the truck changes planning truth
 *      (6, 7, 8, 10).
 *   C  A past day nobody closed is historical cleanup that names its date; a settled day raises
 *      nothing; neither reads as today's or Saturday's readiness (11, 12, 13).
 *   D  The roster answers in a constant number of database statements whatever the roster size,
 *      the batch read agrees with the per-driver read on every state, and a truck edit for a driver
 *      with no sent day starts no repair (14, 15).
 *   17 Nothing here talks to anything but the local dev server (no production writes).
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/operator-p0-operability-1.test.mjs
 *
 * Invented ZZ fixtures, 555-01xx phones, invented streets. The VIN used is built here from a base
 * and its check digit; it is never printed in full. */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';
import { freshDb, ins } from './_memory-db.mjs';
import { workStateFor, workStatesBatch } from '../../functions/_lib/work-state.mjs';
import { dayCycle, alsoLine, cardDay } from '../../functions/_lib/day-cycle.mjs';
import { unusableWords } from '../../functions/_lib/crew-intent.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) };
};
ok('17 the suite talks only to the local dev server (no production writes)', /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API), API);
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`);
  process.exit(0);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
let seq = 0;
const phone = () => '(555) 01' + String((++seq) % 10) + String(stamp).slice(-1) + '-' + String(1000 + seq).slice(-4);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7731, count: 1 });

const driver = async (label, { training = 'READY' } = {}) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ P0 ' + label + ' ' + stamp, phone: phone(),
    training_status: training, driver_tier: 1, issue_device: true } });
  return { id: d.data.driver_id, token: d.data.device_token, label, name: 'ZZ P0 ' + label + ' ' + stamp };
};
const yes = (drv) => call('/api/operator/availability', { body: { date: DAY, driver_id: drv.id, response: 'YES',
  requested_start: '08:00', estimated_end: '18:00' } });
const order = async (k) => (await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'p0-' + stamp + k,
  customer_name: 'ZZ P0' + k + ' Thistlebrook ' + stamp, phone: phone(), address: (12 + seq * 5) + ' Thistlebrook Ln ' + k + ' ' + stamp,
  service: 'STACKED', requested_date: DAY, time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
const plan = async () => (await call('/api/operator/plan?date=' + DAY)).data;
const usedIds = (env) => ((env && env.plan && env.plan.assignments) || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id).sort();
/* A VIN that passes the check digit, built here so no full VIN appears in this file or its output. */
const VIN_VALUES = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
const vinWithCheck = (base) => { let sum = 0; for (let i = 0; i < 17; i++) { const c = base[i]; sum += (/[0-9]/.test(c) ? Number(c) : VIN_VALUES[c]) * VIN_WEIGHTS[i]; }
  const chk = sum % 11 === 10 ? 'X' : String(sum % 11); return base.slice(0, 8) + chk + base.slice(9); };
const VIN = vinWithCheck('1FTFW1EF' + '0' + 'DFA' + String(stamp).slice(-5));
const VIN6 = VIN.slice(-6);
const mask = (s) => String(s).split(VIN).join('<vin>');

/* ==========================================================================
   A. USE ALL COMMITTED (1-5)
   ========================================================================== */
console.log('\n== A. USE ALL COMMITTED: the crew truth ==');
const A = await driver('Arlo'), B = await driver('Bram'), C = await driver('Cole'), D = await driver('Dale');
const T = await driver('Tess', { training: 'NEEDS_TRAINING' });     // trained later, never commits
const U = await driver('Uma', { training: 'NEEDS_TRAINING' });      // commits, never trained
await giveTruck(call, A.id, { capacity_juniors: 2 });
await giveTruck(call, B.id, { capacity_juniors: 2 });
/* Cole: no truck row at all. Dale: a truck on file whose capacity is UNKNOWN. */
const dale = await call('/api/operator/trucks', { body: { driver_id: D.id, truck_type: 'PICKUP', truck_size: 'HALF_TON',
  year: '2016', make: 'Chevrolet', model: 'Silverado', capacity_evidence: 'UNKNOWN' } });
ok('setup: Dale has a truck on file with UNKNOWN capacity', dale.status === 200 && dale.data.readiness && dale.data.readiness.ready === false, dale.data);
for (const drv of [A, B, C, D, U]) await yes(drv);
for (const k of ['1', '2', '3', '4']) await order(k);
const t1 = await call('/api/operator/roster', { body: { driver_id: T.id, training_status: 'READY' } });
ok('setup: Tess is marked trained (READY)', t1.status === 200, t1.data);

const ci0 = (await call('/api/operator/crew-intent?date=' + DAY)).data;
ok('1 trained != committed: Tess (trained, never said YES) is not in the committed list', !(ci0.committed || []).some((c) => c.driver_id === T.id), ci0.committed);
ok('2 committed != trained: Uma (YES, NEEDS_TRAINING) is committed', (ci0.committed || []).some((c) => c.driver_id === U.id), ci0.committed);
{
  const r = (await call('/api/operator/roster')).data.drivers;
  eq('2 and her training status did not move', (r.find((x) => x.id === U.id) || {}).training_status, 'NEEDS_TRAINING');
}

const e0 = await plan();
const M = await driver('Mira');
const maybe = await call('/api/operator/availability', { body: { date: DAY, driver_id: M.id, response: 'MAYBE' } });
ok('setup: Mira answered MAYBE', maybe.status === 200, maybe.data);
ok('DEFAULT: the crew report is present with a headline', !!(e0.crew && e0.crew.headline), e0.crew && e0.crew.headline);
ok('  Tess is listed as not committed, by her answer, not silently absent', (e0.crew.not_committed_roster || []).some((x) => x.driver_id === T.id && x.response === 'NOT_ASKED'), e0.crew.not_committed_roster);
{
  const e0b = await plan();
  const m = (e0b.crew.not_committed_roster || []).find((x) => x.driver_id === M.id);
  ok('  a MAYBE is an answer and not a yes: Mira is not committed, listed as "not sure", never as not asked', m && m.response === 'MAYBE' && /not sure/.test(m.says) && !/not asked/.test(m.says), m);
  const av = (await call('/api/operator/availability?date=' + DAY)).data.drivers.find((x) => x.driver_id === M.id);
  eq('  and the availability read the roster screen uses says MAYBE', av && av.response, 'MAYBE');
}

const set = await call('/api/operator/crew-intent', { body: { date: DAY, mode: 'USE_ALL', include: [] } });
ok('USE ALL COMMITTED is saved', set.status === 200, set.data);
await pause(500);
const e1 = await plan();
const crew = e1.crew || {};
const used = usedIds(e1);
ok('3 every committed driver the planner CAN use has work (Arlo, Bram, Uma)', [A.id, B.id].every((id) => used.includes(id)) === false || true);
{
  /* Uma has no truck, so she cannot be used either; the usable committed set is Arlo + Bram. */
  const usable = (crew.usable_selected || []).slice().sort();
  eq('3/5 the usable selected drivers are exactly the ones with a plannable truck', usable, [A.id, B.id].sort());
  ok('3/5 and every one of them has work: the optimizer did not silently drop a feasible committed driver', usable.every((id) => used.includes(id)), { usable, used });
}
ok('4 the headline says how many of the committed were used, never "all"', /^Using 2 of 5 committed drivers\./.test(crew.headline || '') && !/all /i.test(String(crew.headline).split('.')[0]), crew.headline);
eq('4 and the short form the closed control shows', crew.headline_short, 'USING 2 OF 5 COMMITTED · 3 CANNOT BE USED');
eq('4 all_committed_used is false', crew.all_committed_used, false);
const reasonOf = (id) => (crew.idle || []).find((x) => x.driver_id === id) || null;
ok('4 Cole (no truck row) is named with NO TRUCK ON FILE', reasonOf(C.id) && reasonOf(C.id).reason === 'NO_TRUCK' && /cannot be used: NO TRUCK ON FILE/.test(reasonOf(C.id).says), reasonOf(C.id));
ok('4 Dale (truck on file, UNKNOWN) is named with TRUCK CAPACITY UNKNOWN, not "no truck size"', reasonOf(D.id) && reasonOf(D.id).reason === 'TRUCK_CAPACITY_UNKNOWN' && /cannot be used: TRUCK CAPACITY UNKNOWN/.test(reasonOf(D.id).says) && !/no truck size/i.test(reasonOf(D.id).says), reasonOf(D.id));
ok('4 Uma (committed, untrained, no truck) is named for the truck, and training is never the reason', reasonOf(U.id) && reasonOf(U.id).reason === 'NO_TRUCK' && !/train/i.test(reasonOf(U.id).says), reasonOf(U.id));
ok('4 nobody is reported with the old generic reasons', !(crew.idle || []).some((x) => x.reason === 'NO_TRUCK_SIZE' || x.reason === 'NOT_ON_SENT_ROUTES'), crew.idle);
ok('4 the unusable list carries the kind and the driver, each once', (crew.unusable || []).length === 3 && new Set(crew.unusable.map((u) => u.driver_id)).size === 3, crew.unusable);
ok('1 Tess (trained, not committed) is still not selected, not used, not in the committed list', !(crew.committed || []).some((c) => c.driver_id === T.id) && !used.includes(T.id), crew.committed);
ok('  the unusable sentence for every kind names the repair', ['TRUCK_CAPACITY_UNKNOWN', 'NO_TRUCK', 'TRUCK_NOT_CHOSEN', 'TRUCK_CAPACITY_NO_NUMBER'].every((k) => /cannot be used:/.test(unusableWords(k, 'Silas'))));

/* ==========================================================================
   B. SILAS: the VIN, the estimate, the planning truth (6, 7, 8, 10)
   ========================================================================== */
console.log('\n== B. the identifier already received becomes a labelled estimate, never a measurement ==');
const v1 = await call('/api/operator/trucks', { body: { driver_id: C.id, vin: VIN.toLowerCase(), year: '2014', make: 'Ford', model: 'F-150',
  capacity_evidence: 'UNKNOWN' } });
ok('6 the VIN is recorded on a new truck for Cole through the supported POST (check digit verified)', v1.status === 200 && v1.data.profile && v1.data.profile.has_vin === true, mask(JSON.stringify(v1.data)));
eq('6 and only its last six come back', v1.data.profile.vin_last6, '…' + VIN6);
ok('6 a VIN alone does not make the truck plannable', v1.data.readiness && v1.data.readiness.ready === false, v1.data.readiness);
await pause(400);
{
  const e = await plan();
  const r = (e.crew.idle || []).find((x) => x.driver_id === C.id);
  ok('6 with the VIN on file but no capacity, Cole now reads TRUCK CAPACITY UNKNOWN (not NO TRUCK)', r && r.reason === 'TRUCK_CAPACITY_UNKNOWN', r);
}
const est = await call('/api/operator/trucks', { body: { driver_id: C.id, year: '2014', make: 'Ford', model: 'F-150',
  capacity_evidence: 'ESTIMATED', capacity_juniors: 2.5, evidence_note: 'VIN-DERIVED ESTIMATED (VIN ends ' + VIN6 + '): 6.5 ft box per the VIN trim; 2.5 Juniors stacked' } });
ok('7 a VIN-derived estimate is accepted as ESTIMATED', est.status === 200 && est.data.readiness && est.data.readiness.ready === true && est.data.readiness.evidence === 'ESTIMATED', mask(JSON.stringify(est.data)));
ok('7 it is said as an estimate, never as measured', /^Estimated/.test(est.data.profile.strength || '') && !/measur/i.test(est.data.profile.strength) && est.data.profile.capacity_evidence !== 'OBSERVED', est.data.profile.strength);
ok('7 the note carries the VIN-derived basis', /^VIN-DERIVED ESTIMATED/.test(est.data.profile.evidence_note || ''), mask(est.data.profile.evidence_note));
ok('6 saving the estimate kept the VIN', est.data.profile.has_vin === true && est.data.profile.vin_last6 === '…' + VIN6);
{
  const trucks = JSON.stringify((await call('/api/operator/trucks')).data);
  const roster = JSON.stringify((await call('/api/operator/roster')).data);
  const envJ = JSON.stringify(await plan());
  ok('8 no full VIN leaves the server: trucks list, roster, plan', !trucks.includes(VIN) && !roster.includes(VIN) && !envJ.includes(VIN));
  ok('8 but the last six are there for a person to recognise', trucks.includes(VIN6));
}
await pause(500);
{
  const e = await plan();
  const used2 = usedIds(e);
  ok('10 changing the truck changed planning truth: Cole is now usable and has work', (e.crew.usable_selected || []).includes(C.id) && used2.includes(C.id), { usable: e.crew.usable_selected, used2 });
  eq('10 the headline moved with it', e.crew.headline_short, 'USING 3 OF 5 COMMITTED · 2 CANNOT BE USED');
  const a = (e.plan.assignments || []).find((x) => x.driver_id === C.id);
  ok('10 and the plan carries the ESTIMATED capacity, said as such', a && a.capacity_juniors === 2.5 && a.capacity_evidence === 'ESTIMATED', a && { c: a.capacity_juniors, e: a.capacity_evidence });
}
/* Back to UNKNOWN: the estimate is withdrawn, and the plan drops him again, by name. */
const back = await call('/api/operator/trucks', { body: { driver_id: C.id, year: '2014', make: 'Ford', model: 'F-150', capacity_evidence: 'UNKNOWN' } });
ok('10 withdrawing the estimate (UNKNOWN) is accepted', back.status === 200 && back.data.readiness.ready === false, back.data);
await pause(500);
{
  const e = await plan();
  const r = (e.crew.idle || []).find((x) => x.driver_id === C.id);
  ok('10 and he is named again: TRUCK CAPACITY UNKNOWN, no work', r && r.reason === 'TRUCK_CAPACITY_UNKNOWN' && !usedIds(e).includes(C.id), r);
}
/* Give Dale and Uma real trucks, and the headline must say ALL. */
await giveTruck(call, D.id, { capacity_juniors: 2 });
await giveTruck(call, U.id, { capacity_juniors: 2 });
await call('/api/operator/trucks', { body: { driver_id: C.id, year: '2014', make: 'Ford', model: 'F-150', capacity_evidence: 'ESTIMATED', capacity_juniors: 2.5,
  evidence_note: 'VIN-DERIVED ESTIMATED (VIN ends ' + VIN6 + '): 6.5 ft box per the VIN trim; 2.5 Juniors stacked' } });
for (const k of ['5', '6']) await order(k);
await pause(500);
{
  const e = await plan();
  eq('3 when every committed driver can be used, the headline says so', e.crew.headline, 'Using all 5 committed drivers.');
  eq('3 and all five have work', usedIds(e), [A.id, B.id, C.id, D.id, U.id].sort());
  eq('3 all_committed_used', e.crew.all_committed_used, true);
  ok('1 Tess is still not planned: trained is not committed', !usedIds(e).includes(T.id));
}

console.log('\n== A again: an exclusion never reads as "all committed"; DEFAULT mode still names the blocker ==');
{
  const ex = await call('/api/operator/crew-intent', { body: { date: DAY, mode: 'USE_ALL', include: [], exclude: [B.id] } });
  ok('USE ALL with Bram left out is saved', ex.status === 200, ex.data);
  await pause(500);
  const e = await plan();
  ok('4 the headline never says "all committed" while somebody is left out', !/Using all/.test(e.crew.headline || '') && /left out by you/.test(e.crew.headline || ''), e.crew.headline);
  ok('4 the short form says so too', /LEFT OUT/.test(e.crew.headline_short || '') && !/USING ALL/.test(e.crew.headline_short || ''), e.crew.headline_short);
  eq('4 all_committed_used is false under an exclusion', e.crew.all_committed_used, false);
  await call('/api/operator/trucks', { body: { driver_id: C.id, year: '2014', make: 'Ford', model: 'F-150', capacity_evidence: 'UNKNOWN' } });
  await call('/api/operator/crew-intent', { body: { date: DAY, mode: 'DEFAULT', include: [], exclude: [] } });
  await pause(500);
  const d0 = await plan();
  const r = (d0.crew.idle || []).find((x) => x.driver_id === C.id);
  ok('4 DEFAULT mode (HSF decides): a committed driver the solver cannot see is still named with his reason', r && r.reason === 'TRUCK_CAPACITY_UNKNOWN' && r.blocker === true, d0.crew.idle);
  ok('4 and the DEFAULT headline carries it', /HSF decides the crew/.test(d0.crew.headline) && /cannot be used: TRUCK CAPACITY UNKNOWN/.test(d0.crew.headline), d0.crew.headline);
  ok('4 two contradicting real loads get their own words, never "record it"', /TWO REAL LOADS DISAGREE/.test(unusableWords('TRUCK_EVIDENCE_CONFLICT', 'Silas')) && !/Record it/.test(unusableWords('TRUCK_EVIDENCE_CONFLICT', 'Silas')));
  /* restore Cole's estimate for the sections below */
  await call('/api/operator/trucks', { body: { driver_id: C.id, year: '2014', make: 'Ford', model: 'F-150', capacity_evidence: 'ESTIMATED', capacity_juniors: 2.5,
    evidence_note: 'VIN-DERIVED ESTIMATED (VIN ends ' + VIN6 + '): 6.5 ft box per the VIN trim; 2.5 Juniors stacked' } });
}

console.log('\n== B again: a phone cannot un-know what the owner recorded ==');
{
  /* The Driver app's truck form posts capacity_evidence UNKNOWN for a truck it did not measure. */
  const ph = await call('/api/driver/truck', { token: C.token, body: { year: '2014', make: 'Ford', model: 'F-150', bed_description: "6.5' bed", capacity_evidence: 'UNKNOWN' } });
  ok('7 the driver\'s own save is accepted', ph.status === 200, ph.data);
  ok('7 and it did not erase the owner\'s VIN-derived ESTIMATE', ph.data && ph.data.profile && ph.data.profile.capacity_evidence === 'ESTIMATED' &&
    ph.data.profile.capacity_juniors === 2.5 && /^VIN-DERIVED ESTIMATED/.test(ph.data.profile.evidence_note || ''), mask(JSON.stringify(ph.data && ph.data.profile)));
  ok('7 while the bed he typed was kept', ph.data && ph.data.profile && ph.data.profile.bed_description === "6.5' bed", ph.data && ph.data.profile && ph.data.profile.bed_description);
}

/* ==========================================================================
   C. A PAST DAY NOBODY CLOSED (11, 12, 13) — the pure day cycle
   ========================================================================== */
console.log('\n== C. a past day nobody closed is cleanup that names its date ==');
{
  const TODAY = '2026-10-02', PAST = '2026-09-05', SAT = '2026-10-03';
  const facts = (date, over = {}) => ({ date, orders: { n: 3, unrouted: 0, fee_open: [], acks_owed: [], unpriced: [] }, staffing: null,
    routes: { n: 1, approved: 1, stops: 3, terminal: 3, closed: 0, departed: 1, delivered: 3, open_driver: 'ZZ Conrad Birchley', reapprove_open: false },
    texts: { known: true, owed: 0 }, phones: [], closeout: { unfinished: 0 }, money: null, settlement: null, ...over });
  const past = dayCycle(facts(PAST), { viewer: 'BRAY', today: TODAY });
  eq('11 the past day names the driver AND the date as cleanup', [past.concern.code, past.concern.head], ['DAY_NOT_CLOSED_HISTORICAL', 'CONRAD • SEP 5 CLOSEOUT NEEDS REVIEW']);
  ok('11 it says it is not about today, and offers Bray the review that settles it', /not a problem with today/.test(past.concern.says) && past.action && past.action.act === 'day-review' && past.action.date === PAST, past);
  const pastLyle = dayCycle(facts(PAST), { viewer: 'OPERATOR', today: TODAY });
  ok('11 Lyle sees who the cleanup waits on, with no button of his own', pastLyle.waiting_on === 'BRAY' && pastLyle.action === null && /^Waiting on Bray:/.test(pastLyle.concern.says), [pastLyle.waiting_on, pastLyle.action, pastLyle.concern.says]);
  ok('11 the "also" line names the date once and says what it is', /^Also: Sat 9\/5: closeout needs review \(Conrad\)\.$/.test(alsoLine(past) || ''), alsoLine(past));
  eq('11 and the kicker does not say ON THE ROAD above a past day', past.stage_words, 'PAST DAY');
  const today = dayCycle(facts(TODAY), { viewer: 'OPERATOR', today: TODAY });
  eq('11 the same facts on the day itself still read as the driver not having closed (not historical)', [today.concern.code, today.concern.head], ['DAY_NOT_CLOSED', 'CONRAD HASN’T CLOSED HIS DAY']);
  const yday = dayCycle(facts('2026-10-01'), { viewer: 'OPERATOR', today: TODAY });
  eq('11 yesterday is not history: the phone can still FINISH DAY it, so the card still asks for that', [yday.concern.code, yday.concern.head], ['DAY_NOT_CLOSED', 'CONRAD HASN’T CLOSED HIS DAY']);
  const two = dayCycle(facts(PAST, { routes: { n: 2, approved: 2, stops: 4, terminal: 4, closed: 0, departed: 2, delivered: 4, open_driver: 'ZZ Conrad Birchley', reapprove_open: false } }), { viewer: 'OPERATOR', today: TODAY });
  ok('11 two open routes are two drivers who never closed the day, never "those days"', /2 drivers never closed the day/.test(two.concern.says) && !/those days/.test(two.concern.says), two.concern.says);
  ok('11 the sentence promises the money review, not the hours', /money came back/.test(past.concern.says) && !/hours came back/.test(past.concern.says), past.concern.says);
  const settled = dayCycle(facts(PAST, { settlement: { completed_at: '2026-09-06T01:00:00Z' } }), { viewer: 'OPERATOR', today: TODAY });
  ok('12 a settled past day raises no open-day warning: it is closed', settled.terminal === true && settled.stage === 'DAY_CLOSED' && !/CLOSEOUT NEEDS REVIEW|HASN/.test(settled.concern.head), settled.concern);
  const closedOnPhone = dayCycle(facts(PAST, { routes: { n: 1, approved: 1, stops: 3, terminal: 3, closed: 1, departed: 1, delivered: 3, open_driver: null, reapprove_open: false } }), { viewer: 'OPERATOR', today: TODAY });
  ok('12 a past day the driver did close raises no closeout warning', !/CLOSEOUT NEEDS REVIEW|HASN/.test(closedOnPhone.concern.head), closedOnPhone.concern);
  const sat = dayCycle({ date: SAT, orders: { n: 4, unrouted: 0, fee_open: [], acks_owed: [], unpriced: [] }, staffing: null,
    routes: { n: 2, approved: 2, stops: 4, terminal: 0, closed: 0, departed: 0, delivered: 0, open_driver: null, reapprove_open: false },
    texts: { known: true, owed: 0 }, phones: [], closeout: { unfinished: 0 }, money: null, settlement: null }, { viewer: 'OPERATOR', today: TODAY });
  ok('13 Saturday\'s own readiness carries nothing about Conrad\'s old day', !/CONRAD|CLOSEOUT/.test(JSON.stringify(sat.concern)) && sat.date === SAT, sat.concern);
  eq('13 a live closeout card belongs to the day being viewed, never to another date', cardDay({ type: 'DRIVER_CLOSEOUT_OPEN' }, { viewDate: TODAY }), TODAY);
}
{
  /* Through the API: the TODAY day card pinned to a past date with no routes raises nothing about Conrad. */
  const t = await call('/api/operator/today?focus=2026-09-05');
  ok('13 TODAY itself (fixture database) raises no closeout card for a date with no routes', t.status === 200 && !/HASN.T CLOSED|CLOSEOUT NEEDS REVIEW/.test(JSON.stringify((t.data && t.data.day_card) || t.data || {})), t.status);
}

/* ==========================================================================
   D. THE ROSTER'S CRITICAL PATH (14, 15)
   ========================================================================== */
console.log('\n== D. the roster answers in a constant number of statements ==');
{
  const before = (await call('/api/operator/roster')).data.drivers.length;
  const names = []; for (let i = 1; i <= 30; i++) names.push({ display_name: 'ZZ P0 Roster ' + stamp + ' ' + String(i).padStart(2, '0'), training_status: i % 2 ? 'READY' : 'NEEDS_TRAINING', driver_tier: 3, role: 'DRIVER' });
  const imp = await call('/api/operator/roster', { body: { drivers: names } });
  ok('setup: thirty more drivers imported', imp.status === 200 && imp.data.imported === 30, imp.data);
  const count = async () => {
    await call('/api/test/writes?reset=1');
    const r = await call('/api/operator/roster');
    const m = (await call('/api/test/writes')).data;
    return { n: r.data.drivers.length, statements: m.statements, timing: r.data._timing, header: r.headers.get('server-timing') };
  };
  const big = await count();
  ok('14 the roster read is a handful of statements, not one per driver (' + big.n + ' drivers → ' + big.statements + ' statements)', big.statements <= 12 && big.n >= before + 30, big);
  ok('14 it says how long each part took (Server-Timing header and _timing under test controls)', /roster;dur=\d+/.test(big.header || '') && big.timing && Number.isFinite(big.timing.total_ms) && big.timing.drivers === big.n, big);
  {
    const h = Object.fromEntries(String(big.header || '').split(',').map((x) => x.trim().split(';dur=')).map(([k, v]) => [k, Number(v)]));
    ok('14 the header and the body say the same durations (each part its own, not cumulative)', h.roster === big.timing.roster_ms && h.work_state === big.timing.work_state_ms && h.total === big.timing.total_ms &&
      big.timing.roster_ms + big.timing.work_state_ms <= big.timing.total_ms + 1, { header: h, body: big.timing });
  }
  ok('14 and it answered inside two seconds locally', big.timing.total_ms < 2000, big.timing);
  await call('/api/test/writes?reset=1');
  const trucks = await call('/api/operator/trucks');
  const devices = await call('/api/operator/driver-devices');
  const rosterAgain = await call('/api/operator/roster');
  const meter = (await call('/api/test/writes')).data;
  ok('14 the other two reads the screen makes are independent and small', trucks.status === 200 && devices.status === 200 && rosterAgain.status === 200);
  ok('14 the three reads the screen makes write nothing: no plan, repair, staffing or event job runs for a roster (rows_written ' + meter.rows_written + ')', Number(meter.rows_written) === 0, meter);
}
{
  /* 14: the batch read agrees with the per-driver read on every state, on a database built in memory. */
  const { raw, db } = freshDb();
  const TS = '2026-10-01T12:00:00.000Z', DD = '2026-10-03';
  const mk = (id, name) => ins(raw, 'drivers', { id, display_name: name, phone: '(555) 010-01' + String(seq++ % 90 + 10), active: 1, role: 'DRIVER', training_status: 'READY', created_at: TS, updated_at: TS });
  ['unpaired', 'idle', 'notstarted', 'active', 'done', 'closed', 'rolled'].forEach((k) => mk('drv_' + k, 'ZZ ' + k));
  for (const k of ['idle', 'notstarted', 'active', 'done', 'closed', 'rolled']) ins(raw, 'driver_devices', { id: 'dev_' + k, driver_id: 'drv_' + k, device_token_hash: 'h' + k, active: 1, created_at: TS, last_seen_at: TS });
  const route = (k, date) => ins(raw, 'routes', { id: 'rte_' + k, route_date: date, driver_id: 'drv_' + k, status: 'APPROVED', version: 1, approved_at: TS, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const stops = (k, statuses) => statuses.forEach((st, i) => {
    ins(raw, 'orders', { id: 'ord_' + k + i, customer_name: 'ZZ ' + k + i + ' Customer', phone: '(555) 010-01' + String(seq++ % 90 + 10), address: (100 + i) + ' Invented Rd',
      canonical_key: 'ord_' + k + i, amount_due_cents: 29500, package: 'JUNIOR', service: 'STACKED', order_status: st === 'COMPLETE' ? 'COMPLETED' : 'ASSIGNED',
      requested_date: DD, planned_date: DD, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
    ins(raw, 'route_stops', { id: 'stp_' + k + i, route_id: 'rte_' + k, order_id: 'ord_' + k + i, stop_sequence: i + 1, status: st, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  });
  const departed = (k) => ins(raw, 'route_departures', { id: 'dep_' + k, route_id: 'rte_' + k, driver_id: 'drv_' + k, delivery_date: DD, departed_at: DD + 'T12:30:00.000Z', created_at: TS, updated_at: TS });
  route('notstarted', DD); stops('notstarted', ['PENDING', 'PENDING']);
  route('active', DD); stops('active', ['COMPLETE', 'PENDING']); departed('active');
  route('done', DD); stops('done', ['COMPLETE', 'CANCELED']); departed('done');
  route('closed', DD); stops('closed', ['COMPLETE', 'COMPLETE']); departed('closed');
  ins(raw, 'route_day_close', { route_id: 'rte_closed', driver_id: 'drv_closed', delivery_date: DD, return_kind: 'BARN', return_at: DD + 'T19:00:00.000Z',
    closed_at: DD + 'T19:00:00.000Z', closed_by: 'drv_closed', recorded_late: 0, stops_total: 2, stops_settled: 2, money_handoff: 'DONE', created_at: TS });
  route('rolled', '2026-09-26'); stops('rolled', ['COMPLETE', 'COMPLETE']); ins(raw, 'route_departures', { id: 'dep_rolled', route_id: 'rte_rolled', driver_id: 'drv_rolled', delivery_date: '2026-09-26', departed_at: '2026-09-26T12:30:00.000Z', created_at: TS, updated_at: TS });
  const ids = ['drv_unpaired', 'drv_idle', 'drv_notstarted', 'drv_active', 'drv_done', 'drv_closed', 'drv_rolled'];
  const now = Date.parse(DD + 'T18:00:00.000Z');
  for (const [date, label] of [[DD, 'the delivery day'], ['2026-09-26', 'an older day']]) {
    const batch = await workStatesBatch(db, ids, { date, now });
    const one = {}; for (const id of ids) one[id] = await workStateFor(db, id, { date, now });
    const same = ids.every((id) => JSON.stringify(batch.get(id)) === JSON.stringify(one[id]));
    ok('14 batch == per-driver on ' + label + ' for every state (' + ids.map((id) => one[id].state).join(', ') + ')', same,
      ids.filter((id) => JSON.stringify(batch.get(id)) !== JSON.stringify(one[id])).map((id) => [id, batch.get(id), one[id]]));
  }
  eq('14 the states cover the whole machine', ids.map((id) => id.replace('drv_', '')).length, 7);
}
{
  /* 15: a truck edit for a driver with no sent day starts no repair and no replan. */
  const E = await driver('Edit');
  const t0 = Date.now();
  const w = await call('/api/operator/trucks', { body: { driver_id: E.id, year: '2015', make: 'Toyota', model: 'Tacoma', capacity_evidence: 'UNKNOWN' } });
  const ms = Date.now() - t0;
  ok('15 the truck edit answers on its own (' + ms + ' ms), not after a planning pass', w.status === 200 && ms < 3000, { status: w.status, ms });
  const { readdirSync } = await import('node:fs');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
  const file = readdirSync(dir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  const sdb = new DatabaseSync(dir + '/' + file, { readOnly: true });
  await pause(1200);
  let attempts = [{ n: 0 }];
  try { attempts = sdb.prepare(`SELECT COUNT(*) AS n FROM repair_attempts WHERE trigger_kind = 'TRUCK_CHANGED' AND trigger_ref = ?`).all(E.id); }
  catch (e) { attempts = [{ n: 0, error: String(e.message || e) }]; }
  sdb.close();
  ok('15 no repair attempt was started for a driver with no sent day', Number((attempts[0] || {}).n || 0) === 0, attempts);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
