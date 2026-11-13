/* THE DAY PACKET: DRIVER GROUP TEXT AND LYLE TEXT, FROM THE PLAN AS SENT
 * (day-packet-1 2026-10-02, reshaped by owner-review-train-3 2026-10-08).
 *
 *   PART A (pure)    buildDayPacket over hand-built facts: the exact sent times in both texts, nothing
 *                    invented ("(not in the plan yet)" where the plan holds no time), the equipment
 *                    exception, the optional weather line, the loading order, Lyle's arrival / owner-out /
 *                    reload piles, the fingerprint moving with the plan and not with status.
 *   PART P (pure)    packetStates over stored rows: NOT_SENT, SENT, STALE_NEW_PLAN (old text kept, new draft
 *                    NOT SENT), PLAN_CHANGING; COPY is not a state transition.
 *   PART S (static)  drafts only (no SMS, no provider), phone readiness and the committed plan are reused,
 *                    the migration is not destructive and no planning trigger watches the new tables.
 *   PART L (live)    a real day planned and sent on the local server: the drafts appear after APPROVE & SEND
 *                    from exactly the sent plan's times; reading writes nothing; COPY does not mark sent and
 *                    I SENT IT does (once); an equipment exception changes the draft; a plan change after
 *                    sent shows STALE, NEW PLAN with a regenerated NOT SENT draft and keeps the old record;
 *                    a refused I SENT IT (stale fingerprint, gaps remain) records nothing.
 *                    NOT RUN when no server answers.
 *
 *   node tests/backend/day-packet-1.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { toldClockFromPlan } from '../../functions/_lib/told-barn-time.mjs';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { buildDayPacket, fingerprintOf, firstName, plainText, clockMin, GAP, CREW_CLOSING } from '../../functions/_lib/day-packet.mjs';
import { packetStates } from '../../functions/_lib/day-packet-store.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

const read = (f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*--.*$/gm, '');
let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const DASH = /[—–]/;

/* ======================================================================================== */
console.log('\n==== PART A: pure ====');
const seg = (n, o = {}) => ({ segment: n, is_reload: n > 1, at_home_base: true, load_point_name: null,
  loading_starts: null, leaves_barn: null, back_at_barn: null, count: n === 1 ? 'NO_COUNT' : 'COUNT', count_target_pieces: n === 1 ? null : 210, ...o });
const st = (id, load, seq, o = {}) => ({ order_id: id, load_index: load, stop_sequence: seq, time_commitment: null, status: 'PENDING', ...o });
const A = () => ({ driver_id: 'drv_a', driver_name: 'ZZ Lowell Ashby', route_id: 'rte_a', route_version: 1,
  starts_at_barn: '7:30 AM', finishes: '1:40 PM',
  load_segments: [seg(1, { loading_starts: '7:30 AM', leaves_barn: '7:50 AM', back_at_barn: '10:40 AM' }),
                  seg(2, { loading_starts: '10:40 AM', leaves_barn: '11:05 AM', back_at_barn: '1:20 PM' })],
  stops: [st('o1', 1, 1), st('o2', 1, 2), st('o3', 2, 3)] });
const B = () => ({ driver_id: 'drv_b', driver_name: 'Wren Hale', route_id: 'rte_b', route_version: 2,
  starts_at_barn: '8:15 AM', finishes: '12:05 PM',
  load_segments: [seg(1, { loading_starts: '8:15 AM', leaves_barn: '8:35 AM', back_at_barn: '12:05 PM' })],
  stops: [st('o4', 1, 1), st('o5', 1, 2)] });
const READY = (id) => ({ driver_id: id, state: 'READY', ready: true, why: null, action: null });
const facts = (over = {}) => ({
  date: '2031-05-17',
  plan: { plan_kind: 'ROUTE', plan_kind_label: 'ROUTE', plan_version: 3, assignments: [A(), B()] },
  repair: { needed: false, reasons: [] },
  phones: [READY('drv_a'), READY('drv_b')],
  availability: [{ driver_id: 'drv_a', response: 'YES' }, { driver_id: 'drv_b', response: 'YES' }],
  gear: [], departed: new Set(), equipment: [], weather: null,
  trucks: { drv_a: { id: 't_a', capacity: 2 }, drv_b: { id: 't_b', capacity: 4 } },
  isToday: false, ...over });
{
  const p = buildDayPacket(facts());
  const g = p.texts.DRIVER_GROUP.text, j = p.texts.LYLE.text;
  eq('two drafts, one for the drivers\' group and one for Lyle', Object.keys(p.texts).sort(), ['DRIVER_GROUP', 'LYLE']);
  eq('the plan version it was drafted from', p.plan_version, 3);
  /* crew-text-1 (owner 10/17): the crew text is the schedule and nothing else; its own suite is crew-text.test.mjs. */
  ok('GROUP: opens with the day', /^Saturday May 17 schedule\n\n/.test(g), g);
  ok('GROUP: each driver\'s barn time (the exact line pay reads), and who loads first',
    /^Lowell: at the barn 7:15 AM, loads first\.$/m.test(g) && /^Wren: at the barn 8:00 AM\.$/m.test(g), g);
  ok('GROUP: a reload between the stops, with its time', /^2\. .*\nReload at the barn around 10:40\n3\. /m.test(g), g);
  ok('GROUP: done about, per driver', /^Done about 1:20 PM\.$/m.test(g) && /^Done about 12:05 PM\.$/m.test(g), g);
  ok('GROUP: the rules every driver knows are gone; one closing line instead',
    !/One truck in the barn|Tap GO|FINISH DAY|looks wrong/.test(g) && g.endsWith(CREW_CLOSING), g);
  ok('GROUP: no order ids', !/o1|o2|o3|o4|o5/.test(g), g);
  ok('GROUP: "about" only on the done time; the barn time is an instruction', (g.match(/\babout\b/g) || []).length === 2 && !/at the barn about/.test(g), g);
  ok('LYLE: when he must arrive, the first driver, later arrivals', /Be at the barn by 7:15 AM, when Lowell arrives\./.test(j) &&
    /First driver: Lowell 7:15 AM\. Later: Wren 8:00 AM\./.test(j), j);
  ok('LYLE: loading order and one truck in the barn', /Loading order: Lowell, then Wren\. One truck in the barn at a time; the others park clear\./.test(j), j);
  ok('LYLE: what drivers handle themselves', /Drivers load, count, strap and run the app themselves, and bring their own wheelbarrow, strap and blower or broom\./.test(j), j);
  ok('LYLE: owner-out is the end of the last load at the barn', /You are out of the barn 11:05 AM, after the last load at the barn\./.test(j) && p.texts.LYLE.owner_out.at === '11:05 AM', j);
  ok('LYLE: the reload before he is out, and the pile to stage', /Reloads before you are out: Lowell 10:40 AM: stage 210 pieces at the barn\./.test(j), j);
  ok('LYLE: expected returns', /Back at the barn: Wren 12:05 PM, Lowell 1:20 PM\./.test(j), j);
  ok('LYLE: no exceptions means no "To watch" line', !/To watch/.test(j), j);
  ok('LYLE: short (10 lines or fewer)', j.split('\n').length <= 10, j.split('\n').length);
  ok('no em or en dash in either', !DASH.test(g) && !DASH.test(j));
  ok('nothing is missing, so no marker anywhere', !g.includes(GAP) && !j.includes(GAP) && p.texts.DRIVER_GROUP.gaps === 0 && p.texts.LYLE.gaps === 0);
  ok('drafts only', /^NOTHING/.test(p.sends));
  const est = buildDayPacket(facts({ plan: { ...facts().plan, plan_kind: 'CAPACITY_DRAFT' } }));
  ok('an estimated plan never says "about" for a barn arrival (it is an instruction)',
    /^Lowell: at the barn 7:15 AM, loads first\.$/m.test(est.texts.DRIVER_GROUP.text), est.texts.DRIVER_GROUP.text);
}

console.log('\n== NOTHING INVENTED: what the plan does not hold is omitted and marked ==');
{
  const ex = facts();
  ex.plan.assignments[1].starts_at_barn = null;
  ex.plan.assignments[1].load_segments.forEach((s) => { s.back_at_barn = null; s.loading_starts = null; s.leaves_barn = null; });
  ex.plan.assignments[1].finishes = null;
  const p = buildDayPacket(ex);
  const g = p.texts.DRIVER_GROUP.text, j = p.texts.LYLE.text, wren = p.drivers[1];
  ok('GROUP: a missing barn arrival carries the visible marker, not a guess', g.includes('Wren: at the barn ' + GAP + '.'), g);
  ok('GROUP: a missing return is left out, not guessed (an estimate is not an instruction)', !/Wren[^\n]*\n(?:[^\n]+\n)*Done about/.test(g.split('\n\n').find((b) => b.startsWith('Wren')) + '\n'), g);
  ok('GROUP: a driver with no loading time does not load first', !/Wren:.*loads first/.test(g), g);
  ok('LYLE: Wren\'s arrival and return carry the marker, and Lyle is not told Wren arrives at a guessed time', j.includes('Wren ' + GAP) && !/Wren 8:15/.test(j), j);
  ok('the owner is told which facts are missing, in words', wren.missing.some((m) => /Barn arrival time for Wren/.test(m)) &&
    wren.missing.some((m) => /Departure time for Wren/.test(m)) && wren.missing.some((m) => /Return time for Wren/.test(m)), wren.missing);
  ok('the gap count is on each draft', p.texts.DRIVER_GROUP.gaps >= 1 && p.texts.LYLE.gaps >= 2, [p.texts.DRIVER_GROUP.gaps, p.texts.LYLE.gaps]);
  ok('no time is made up: every clock in a text is a clock in the plan', (() => {
    const clocks = (g + '\n' + j).match(/\d{1,2}:\d{2} [AP]M/g) || [];
    /* The barn time is the TOLD time (operator-walkthrough-fixes-1): the plan's start a quarter earlier, never invented. */
    const plan = JSON.stringify(ex.plan.assignments) + ' ' + ex.plan.assignments.map((a) => toldClockFromPlan(a.starts_at_barn)).join(' ');
    return clocks.every((c) => plan.includes(c));
  })());
  const lastOnly = facts(); lastOnly.plan.assignments[0].load_segments.forEach((s) => { s.back_at_barn = null; }); lastOnly.plan.assignments[0].finishes = null;
  lastOnly.plan.assignments[0].stops[2].planned_departure_min = 12 * 60 + 30;
  const lo = buildDayPacket(lastOnly);
  ok('a repaired day (no barn return) names the return as missing, with the last delivery from the plan, and adds no drive home',
    lo.drivers[0].missing.some((m) => /Return time for Lowell: not in the sent plan; the last delivery should be done about 12:30 PM\./.test(m)) && /^Done about 12:30 PM\.$/m.test(lo.texts.DRIVER_GROUP.text), lo.drivers[0].missing);
}

console.log('\n== THE EQUIPMENT EXCEPTION ==');
{
  const e = buildDayPacket(facts({ equipment: [{ driver_id: 'drv_b', hsf_wheelbarrow: 1, hsf_strap: 0, note: 'his own is broken' }] }));
  const g = e.texts.DRIVER_GROUP.text, j = e.texts.LYLE.text;
  ok('GROUP: the driver with a recorded exception is told in his own block', /^Wren: at the barn 8:00 AM\.\nUsing HSF's wheelbarrow today\.$/m.test(g) && !/^Lowell:[^\n]*\nUsing/m.test(g), g);
  ok('LYLE: told which driver has HSF gear', /\(Wren has HSF's wheelbarrow today\)/.test(j), j);
  ok('the driver\'s row carries the exception for the Operator\'s toggle', e.drivers[1].equipment.hsf_wheelbarrow === true && e.drivers[1].equipment.hsf_strap === false && e.drivers[0].equipment === null, e.drivers.map((d) => d.equipment));
  const both = buildDayPacket(facts({ equipment: [{ driver_id: 'drv_a', hsf_wheelbarrow: 1, hsf_strap: 1, note: null }, { driver_id: 'drv_b', hsf_wheelbarrow: 0, hsf_strap: 1, note: null }] }));
  ok('wheelbarrow and strap, per driver', /Using HSF's wheelbarrow and strap today\./.test(both.texts.DRIVER_GROUP.text) && /Using HSF's strap today\./.test(both.texts.DRIVER_GROUP.text), both.texts.DRIVER_GROUP.text);
  ok('an exception row with both off is no exception', !/Using HSF/.test(buildDayPacket(facts({ equipment: [{ driver_id: 'drv_a', hsf_wheelbarrow: 0, hsf_strap: 0, note: 'x' }] })).texts.DRIVER_GROUP.text));
  ok('the exception changes the fingerprint of both texts (the draft\'s words changed)',
    e.texts.DRIVER_GROUP.fingerprint !== buildDayPacket(facts()).texts.DRIVER_GROUP.fingerprint && e.texts.LYLE.fingerprint !== buildDayPacket(facts()).texts.LYLE.fingerprint);
}

console.log('\n== REFERRALS: said in both texts, where the stop is listed (ops-release-3 merged into the review train) ==');
{
  const refs = [{ order_id: 'o4', customer_name: 'ZZ Pat Smith', driver_id: 'drv_b', driver_name: 'Wren Hale' }];
  const r = buildDayPacket(facts({ referrals: refs }));
  const g = r.texts.DRIVER_GROUP.text, j = r.texts.LYLE.text;
  ok('GROUP: the referral is said on its stop', /^1\. Pat S\.[^\n]*, Wren\u2019s referral$/m.test(g), g);
  ok('LYLE: the same line where the day is listed', /Referrals: Referred by Wren: Pat Smith is Wren\u2019s referral\./.test(j), j);
  ok('  the referrer drives it, so nothing is said about anyone else', !/delivered by/.test(g + j), j);
  const other = buildDayPacket(facts({ referrals: [{ order_id: 'o4', customer_name: 'Pat Smith', driver_id: 'drv_a', driver_name: 'ZZ Lowell Ashby' }] }));
  ok('  an override (somebody else drives it) says who: "delivered by Wren this time"', /Pat Smith is Lowell\u2019s referral, delivered by Wren this time/.test(other.texts.LYLE.text), other.texts.LYLE.text);
  ok('  no referral, no line', !/Referred by/i.test(buildDayPacket(facts()).texts.DRIVER_GROUP.text + buildDayPacket(facts()).texts.LYLE.text));
  ok('  a referral changes both fingerprints (a sent text goes STALE, NEW PLAN)',
    r.texts.DRIVER_GROUP.fingerprint !== buildDayPacket(facts()).texts.DRIVER_GROUP.fingerprint && r.texts.LYLE.fingerprint !== buildDayPacket(facts()).texts.LYLE.fingerprint);
  ok('  no dash in either text', !DASH.test(g + j), g);
}

console.log('\n== WEATHER: optional, editable, never a gate and never part of the plan ==');
{
  const base = buildDayPacket(facts());
  const w = buildDayPacket(facts({ weather: 'Rain after 2 PM, bring dark gear.' }));
  ok('the weather line ends both drafts', w.texts.DRIVER_GROUP.text.endsWith('\nRain after 2 PM, bring dark gear.') && w.texts.LYLE.text.endsWith('\nRain after 2 PM, bring dark gear.'));
  eq('and does not change either fingerprint (a weather edit never makes a sent text stale)', [w.texts.DRIVER_GROUP.fingerprint, w.texts.LYLE.fingerprint], [base.texts.DRIVER_GROUP.fingerprint, base.texts.LYLE.fingerprint]);
  ok('there is no weather fetch anywhere in the packet code', !/fetch\(|api\.weather|openweather|forecast/i.test(read('functions/_lib/day-packet.mjs') + read('functions/_lib/day-packet-store.mjs')));
  ok('an em dash typed in the weather line is stripped', !DASH.test(buildDayPacket(facts({ weather: 'Cold — frost at dawn' })).texts.LYLE.text));
}

console.log('\n== LYLE: reload piles away from the barn, and only the true exceptions ==');
{
  const off = facts();
  off.plan.assignments[0].load_segments[1].at_home_base = false;
  off.plan.assignments[0].load_segments[1].load_point_name = 'Veterans Park';
  const p = buildDayPacket(off);
  ok('an off-barn reload: the wood Lyle brings there, with the pile size and the time', /Wood you bring to a reload point: Lowell 10:40 AM: 210 pieces to Veterans Park\./.test(p.texts.LYLE.text) && !/Reloads before you are out/.test(p.texts.LYLE.text), p.texts.LYLE.text);
  ok('and the drivers are told where he reloads', /^Reload at Veterans Park around 10:40$/m.test(p.texts.DRIVER_GROUP.text), p.texts.DRIVER_GROUP.text);
  const exc = buildDayPacket(facts({ phones: [{ driver_id: 'drv_a', state: 'ROUTE_STALE', ready: false, why: 'ROUTE', action: 'Ask Lowell to open HSF on Wi-Fi.' }, READY('drv_b')],
    availability: [{ driver_id: 'drv_a', response: 'YES' }, { driver_id: 'drv_b', response: 'YES', alt_status: 'PROPOSED' }],
    trucks: { drv_a: { id: 't_a', capacity: null }, drv_b: { id: 't_b', capacity: 4 } } }));
  ok('Lyle\'s "To watch": his own gaps only (a phone, hours not accepted); the truck size is Bray\'s',
    /To watch: Lowell: route not downloaded; Wren: work window not accepted\./.test(exc.texts.LYLE.text) && !/capacity/i.test(exc.texts.LYLE.text), exc.texts.LYLE.text);
  eq('the Operator panel still names every gap with its owner', exc.drivers.map((d) => d.blockers.map((b) => b.label + ':' + b.owner)),
    [['ROUTE NOT DOWNLOADED:LYLE', 'TRUCK CAPACITY UNKNOWN:BRAY'], ['WORK WINDOW NOT ACCEPTED:LYLE']]);
  eq('"To watch" is today\'s status, not the plan: it never changes the fingerprint', exc.texts.LYLE.fingerprint, buildDayPacket(facts()).texts.LYLE.fingerprint);
  const today = buildDayPacket(facts({ isToday: true, gear: [{ driver_id: 'drv_a', item_key: 'STRAPS', state: 'CONFIRMED' }, { driver_id: 'drv_a', item_key: 'WHEELBARROW', state: 'CONFIRMED' }, { driver_id: 'drv_a', item_key: 'BLOWER_BROOM', state: 'CONFIRMED' }] }));
  ok('on the day, unconfirmed gear is a Lyle exception; confirmed gear is silent', /To watch: Wren: required gear unconfirmed\./.test(today.texts.LYLE.text), today.texts.LYLE.text);
  /* owner 2026-10-24: the blower or broom is on the same level. Wheelbarrow and strap without it is still unconfirmed. */
  const twoOnly = buildDayPacket(facts({ isToday: true, gear: [{ driver_id: 'drv_a', item_key: 'STRAPS', state: 'CONFIRMED' }, { driver_id: 'drv_a', item_key: 'WHEELBARROW', state: 'CONFIRMED' }] }));
  ok('  wheelbarrow and strap without the blower or broom is still unconfirmed gear', /Lowell: required gear unconfirmed/.test(twoOnly.texts.LYLE.text), twoOnly.texts.LYLE.text);
  const one = buildDayPacket(facts({ plan: { ...facts().plan, assignments: [A()] } }));
  ok('one driver: no loading order is invented', !/loads first/.test(one.texts.DRIVER_GROUP.text) && /^One truck in the barn at a time\.$/m.test(one.texts.LYLE.text), one.texts.LYLE.text);
}

console.log('\n== FINGERPRINT: the plan\'s words, nothing else ==');
{
  const fp = (f) => buildDayPacket(f).texts.DRIVER_GROUP.fingerprint + '/' + buildDayPacket(f).texts.LYLE.fingerprint;
  const base = fp(facts());
  eq('the same day hashes the same', fp(facts()), base);
  const t1 = facts(); t1.plan.assignments[0].starts_at_barn = '7:45 AM';
  const t2 = facts(); t2.plan.assignments[0].load_segments[1].leaves_barn = '11:30 AM';
  const t3 = facts(); t3.plan.assignments[1].load_segments[0].back_at_barn = '12:30 PM';
  const t5 = facts(); t5.plan.assignments[0].load_segments[0].loading_starts = '8:30 AM';
  const t6 = facts(); t6.plan.assignments.pop();
  for (const [what, f] of Object.entries({ 'a barn time': t1, 'a reload departure': t2, 'a return': t3, 'a load order change': t5, 'a driver dropped': t6 })) ok('changes on ' + what, fp(f) !== base);
  const noise = facts({ phones: [{ driver_id: 'drv_a', state: 'ROUTE_STALE', ready: false, why: 'ROUTE' }, READY('drv_b')] });
  eq('a phone becoming un-ready does not change what was sent', fp(noise), base);
  const ver = facts(); ver.plan.plan_version = 4;
  eq('a new plan VERSION with the same words is not a material change', fp(ver), base);
  const changed = buildDayPacket(facts({ repair: { needed: true, reasons: [{ kind: 'NOT_ON_A_ROUTE', order_id: 'o6', what: 'ZZ New is not on anybody\'s route' }] } }));
  eq('the day moved after it was sent: PLAN_CHANGED, nothing copyable', [changed.status, changed.can_copy], ['PLAN_CHANGED', false]);
  ok('   and it says why and what to do', /Review and send the updated routes/.test(changed.says) && changed.changes[0] === 'ZZ New is not on anybody\'s route');
  eq('no routes sent: no packet, said plainly', [buildDayPacket(facts({ plan: null })).status, buildDayPacket(facts({ plan: null })).can_copy], ['NO_ROUTES', false]);
  eq('first names and plain text helpers', [firstName('ZZ Sable Wren'), firstName('Conrad Ruiz'), firstName(''), plainText('a — b'), clockMin('1:05 PM')], ['Sable', 'Conrad', 'there', 'a, b', 785]);
  eq('fingerprintOf is deterministic', [fingerprintOf('abc'), fingerprintOf('abc') === fingerprintOf('abd')], [fingerprintOf('abc'), false]);
}

/* ======================================================================================== */
console.log('\n==== PART P: message truth (packetStates) ====');
{
  const built = buildDayPacket(facts());
  const gf = built.texts.DRIVER_GROUP.fingerprint, jf = built.texts.LYLE.fingerprint;
  const row = (kind, fp, status, o = {}) => ({ id: 'r_' + kind + fp.slice(0, 3) + status, kind, fingerprint: fp, plan_version: 3, text: 'T', generated_at: '2031-05-16T21:00:00.000Z',
    status, sent_at: null, sent_by: null, sent_text: null, superseded_at: null, ...o });
  let s = packetStates(built, []);
  eq('nothing stored: both NOT SENT, drafts not persisted, plan version and a draft are there', [s.state, s.kinds.DRIVER_GROUP.state_words, s.kinds.DRIVER_GROUP.draft.persisted, s.kinds.LYLE.draft.plan_version, s.all_sent], ['NOT_SENT', 'NOT SENT', false, 3, false]);
  s = packetStates(built, [row('DRIVER_GROUP', gf, 'NOT_SENT'), row('LYLE', jf, 'NOT_SENT')]);
  eq('drafts stored: generated_at is shown; still NOT SENT (copying is not in the store at all)', [s.kinds.DRIVER_GROUP.draft.generated_at, s.kinds.DRIVER_GROUP.draft.persisted, s.state], ['2031-05-16T21:00:00.000Z', true, 'NOT_SENT']);
  s = packetStates(built, [row('DRIVER_GROUP', gf, 'SENT', { sent_at: '2031-05-16T22:00:00.000Z', sent_by: 'BRAY', sent_text: 'the words' })]);
  eq('the group text sent: SENT with who and when, and the exact words; Lyle\'s is still NOT SENT; not all sent', [s.kinds.DRIVER_GROUP.state, s.kinds.DRIVER_GROUP.sent.sent_by, s.kinds.DRIVER_GROUP.sent.sent_at, s.kinds.DRIVER_GROUP.sent.text, s.kinds.LYLE.state, s.all_sent],
    ['SENT', 'BRAY', '2031-05-16T22:00:00.000Z', 'the words', 'NOT_SENT', false]);
  s = packetStates(built, [row('DRIVER_GROUP', gf, 'SENT', { sent_at: 'x', sent_by: 'BRAY' }), row('LYLE', jf, 'SENT', { sent_at: 'y', sent_by: 'OPERATOR' })]);
  eq('both sent: all_sent', [s.all_sent, s.state], [true, 'SENT']);
  /* The plan changes: a new time. */
  const moved = facts(); moved.plan.assignments[0].starts_at_barn = '7:45 AM'; moved.plan.plan_version = 4;
  const nb = buildDayPacket(moved);
  s = packetStates(nb, [row('DRIVER_GROUP', gf, 'SENT', { sent_at: '2031-05-16T22:00:00.000Z', sent_by: 'BRAY', sent_text: 'OLD WORDS' }), row('LYLE', jf, 'SENT', { sent_at: 'y', sent_by: 'OPERATOR', sent_text: 'OLD J' })]);
  eq('the plan changed after both were sent: STALE, NEW PLAN, never "sent"', [s.state, s.kinds.DRIVER_GROUP.state, s.kinds.DRIVER_GROUP.state_words, s.all_sent], ['STALE_NEW_PLAN', 'STALE_NEW_PLAN', 'STALE, NEW PLAN', false]);
  ok('   the old record is kept as what was sent', s.kinds.DRIVER_GROUP.previous_sent.text === 'OLD WORDS' && s.kinds.DRIVER_GROUP.previous_sent.sent_by === 'BRAY' && s.kinds.DRIVER_GROUP.sent === null);
  ok('   and the regenerated draft is new, carries the new time, and is NOT sent', /at the barn 7:30 AM/.test(s.kinds.DRIVER_GROUP.draft.text) && s.kinds.DRIVER_GROUP.draft.plan_version === 4 && s.kinds.DRIVER_GROUP.draft.fingerprint !== gf);
  const undone = packetStates(buildDayPacket(facts()), [row('DRIVER_GROUP', gf, 'SENT', { sent_at: 'a', sent_by: 'BRAY' }), row('DRIVER_GROUP', 'ffffffffffffffff', 'SENT', { sent_at: 'b', sent_by: 'BRAY' })]);
  eq('words that were sent and are the day\'s words again (a change undone) are SENT again', undone.kinds.DRIVER_GROUP.state, 'SENT');
  const changing = packetStates(buildDayPacket(facts({ repair: { needed: true, reasons: [{ kind: 'K', what: 'w' }] } })), [row('DRIVER_GROUP', gf, 'SENT', { sent_at: 'a', sent_by: 'BRAY' })]);
  eq('the day moved and the new routes are not sent: PLAN CHANGED, no draft, and the sent record is not called current', [changing.state, changing.kinds.DRIVER_GROUP.state, changing.kinds.DRIVER_GROUP.draft, changing.all_sent], ['PLAN_CHANGING', 'PLAN_CHANGING', null, false]);
  eq('no routes: no states', packetStates(buildDayPacket(facts({ plan: null })), []).state, 'NO_ROUTES');
}

/* ======================================================================================== */
console.log('\n==== PART S: static ====');
{
  const lib = read('functions/_lib/day-packet.mjs'), store = read('functions/_lib/day-packet-store.mjs'), api = read('functions/api/operator/day-packet.js');
  const mig = read('migrations/0094_day_packets.sql');
  ok('no send path: no SMS, no provider, no customer communication rows from a packet', !/twilio|sms:|sendMessage|recordCommunication|communication_events/i.test(code('functions/_lib/day-packet.mjs') + code('functions/_lib/day-packet-store.mjs') + code('functions/api/operator/day-packet.js')));
  ok('the pure builder writes nothing', !/\b(INSERT|UPDATE|DELETE)\b/.test(lib.replace(/\/\*[\s\S]*?\*\//g, '')));
  ok('the GET handler writes nothing (writes are in the POST actions only)', (() => { const get = api.slice(api.indexOf('onRequestGet'), api.indexOf('onRequestPost')); return !/INSERT|UPDATE|DELETE|ensureDayPackets|markSent/.test(get); })());
  ok('phone readiness is reused, not re-judged; the plan and change detection are the existing ones',
    /import \{ phoneReadinessForDay, currentDriverGeneration \} from '\.\/phone-readiness\.mjs'/.test(lib) && /import \{ committedPlan, repairSignals \} from '\.\/committed-plan\.mjs'/.test(lib) && !/device_readiness|judgeDevice/.test(lib));
  ok('the migration only creates (not destructive) and the new tables are not planning inputs', !/\b(DROP|ALTER TABLE|DELETE FROM|UPDATE )/i.test(mig.replace(/--.*$/gm, '')) &&
    !/day_packet/.test(read('migrations/0016_transactional_planning_authority.sql')));
  ok('I SENT IT is idempotent in the database: one SENT row per (date, kind, fingerprint)', /CREATE UNIQUE INDEX IF NOT EXISTS uq_day_packets_sent ON day_packets \(delivery_date, kind, fingerprint\) WHERE status = 'SENT'/.test(mig));
  ok('plan.js drafts the packets after the commit and never lets that fail the approval', /ensureDayPackets\(db, date/.test(read('functions/api/operator/plan.js')) && /\.catch\(\(\) => null\)/.test(read('functions/api/operator/plan.js')));
}

/* ======================================================================================== */
console.log('\n==== PART L: live ====');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let d = null; try { d = JSON.parse(text); } catch { d = text; }
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });
const stamp = String(Date.now()).slice(-6);
const [D] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6611, count: 1 });
const pk = async (date = D) => (await req('/api/operator/day-packet?date=' + date)).data;
const post = (b) => req('/api/operator/day-packet', { body: b });

const mkDriver = async (name, i, cap) => {
  const d = await req('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 010-01' + String(80 + i),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: cap, evidence_note: 'day-packet fixture. Not a real measurement.' });
  await req('/api/operator/availability', { body: { date: D, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  return { id: d.data.driver_id, token: d.data.device_token, first: name.split(' ')[1] };
};
const ALPHA = await mkDriver('ZZ Ardent Packet', 1, 1);
const BETA = await mkDriver('ZZ Brisk Packet', 2, 2);
const order = async (k, i, date = D) => (await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpk-' + k + '-' + stamp,
  customer_name: 'ZZ Packet ' + k + ' ' + stamp, phone: '(555) 010-01' + String(90 + i), address: (200 + i) + ' Invented Packet Ln, Cumming',
  service: 'STACKED', requested_date: date, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
const ORD = [];
for (const [i, k] of ['a', 'b', 'c', 'd'].entries()) ORD.push(await order(k, i));

const before = await pk();
eq('before anything is sent: no routes, no drafts', [before.status, Object.keys(before.packets)], ['NO_ROUTES', []]);
const ap = await approveDay(call, D);
ok('setup: a four-order day planned and sent to two drivers', ap.ok, ap);
const planned = JSON.parse(sql(`SELECT plan_json FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`) || '[]');
const planVersion = Number(sql(`SELECT version FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`));

/* The drafts are stored after APPROVE & SEND (waitUntil): wait for them, a bounded time. */
let p0 = await pk();
for (let i = 0; i < 40 && !(p0.packets.DRIVER_GROUP && p0.packets.DRIVER_GROUP.draft && p0.packets.DRIVER_GROUP.draft.persisted); i++) { await new Promise((r) => setTimeout(r, 250)); p0 = await pk(); }
const G0 = p0.packets.DRIVER_GROUP, J0 = p0.packets.LYLE;
ok('APPROVE & SEND drafted both texts from the plan it just sent (stored, with plan version and generated_at)', G0.draft.persisted && J0.draft.persisted &&
  G0.draft.plan_version === planVersion && J0.draft.plan_version === planVersion && !!G0.draft.generated_at, [G0.draft, J0.draft]);
eq('both are NOT SENT', [G0.state, J0.state, p0.all_sent], ['NOT_SENT', 'NOT_SENT', false]);
for (const a of planned) {
  const first = String((p0.drivers.find((d) => d.driver_id === (a.driver_id || a.driverId)) || {}).first_name);
  const segs = a.load_segments || [];
  /* crew-text-1: the crew text carries the barn time and the stops; the departure is the app's, not the chat's. */
  ok('exact times: ' + first + '\'s barn arrival is the sent plan\'s own',
    new RegExp('^' + first + ': at the barn ' + toldClockFromPlan(a.starts_at_barn) + '(, loads first)?\\.$', 'm').test(G0.draft.text), G0.draft.text);
  const lastBack = segs.length ? segs[segs.length - 1].back_at_barn : null;
  if (lastBack) ok('exact times: ' + first + '\'s expected return is the sent plan\'s last back-at-barn', G0.draft.text.split('\n\n').some((b) => b.startsWith(first + ': at the barn') && b.includes('\nDone about ' + lastBack + '.')), [first, lastBack]);
}
ok('Lyle\'s text names the first arrival from the plan', J0.draft.text.includes('Be at the barn by ' + toldClockFromPlan([...planned].map((a) => a.starts_at_barn).sort((x, y) => clockMin(x) - clockMin(y))[0])), J0.draft.text);
ok('no marker on a normally sent day, and no em dash', !G0.draft.text.includes(GAP) && !J0.draft.text.includes(GAP) && !DASH.test(G0.draft.text + J0.draft.text) && G0.gaps === 0);
const rowsAfterApprove = Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)}`));
eq('two stored drafts, one per kind', rowsAfterApprove, 2);
for (let i = 0; i < 3; i++) await pk();
eq('reading writes nothing', Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)}`)), 2);
const commsBefore = Number(sql(`SELECT COUNT(*) FROM communication_events`));

console.log('\n== COPY is not SENT; I SENT IT is ==');
/* COPY and OPEN MESSAGES are client-only: the server has no endpoint for them. Reading again changes nothing. */
const afterCopy = await pk();
eq('after a COPY (no server call exists for it) the draft is still NOT SENT', afterCopy.packets.DRIVER_GROUP.state, 'NOT_SENT');
const gp = afterCopy.packets.DRIVER_GROUP.draft;
const refusedStale = await post({ action: 'SENT', date: D, kind: 'DRIVER_GROUP', fingerprint: 'deadbeefdeadbeef' });
ok('I SENT IT with words that are not the day\'s words is refused and records nothing', refusedStale.status === 409 && refusedStale.data.error.code === 'STALE_DRAFT' &&
  Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND status = 'SENT'`)) === 0, refusedStale.data);
const refusedKind = await post({ action: 'SENT', date: D, kind: 'NOPE', fingerprint: gp.fingerprint });
eq('an unknown kind is refused', refusedKind.status, 400);
const refusedGap = await post({ action: 'SENT', date: D, kind: 'DRIVER_GROUP', fingerprint: gp.fingerprint, text: gp.text + '\nWren ' + GAP });
ok('a text that still says "(not in the plan yet)" cannot be recorded as sent', refusedGap.status === 409 && refusedGap.data.error.code === 'GAPS_REMAIN', refusedGap.data);
const sentG = await post({ action: 'SENT', date: D, kind: 'DRIVER_GROUP', fingerprint: gp.fingerprint, text: gp.text + '\nSee you there.' });
ok('I SENT IT records it: SENT, by whom, when, the exact words, the plan version', sentG.status === 200 && sentG.data.recorded === true && sentG.data.sent.sent_by && sentG.data.sent.sent_at &&
  sentG.data.sent.text.endsWith('See you there.') && sentG.data.sent.plan_version === planVersion, sentG.data);
const again = await post({ action: 'SENT', date: D, kind: 'DRIVER_GROUP', fingerprint: gp.fingerprint });
ok('saying it twice is not sending it twice', again.status === 200 && again.data.already === true &&
  Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`)) === 1, again.data);
let p1 = await pk();
eq('the group text reads SENT; Lyle\'s is still NOT SENT; the day is not "all sent"', [p1.packets.DRIVER_GROUP.state, p1.packets.LYLE.state, p1.all_sent], ['SENT', 'NOT_SENT', false]);
eq('the stored row is the record: sent_text exactly as sent', sql(`SELECT sent_text FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`).endsWith('See you there.'), true);
eq('no customer communication row came from any of this', Number(sql(`SELECT COUNT(*) FROM communication_events`)), commsBefore);
const sentJ = await post({ action: 'SENT', date: D, kind: 'LYLE', fingerprint: p1.packets.LYLE.draft.fingerprint });
p1 = await pk();
eq('both recorded: all sent', [sentJ.status, p1.all_sent, p1.state], [200, true, 'SENT']);

console.log('\n== THE EQUIPMENT EXCEPTION changes the draft; the packet then needs sending again ==');
const alphaD = p1.drivers[0];
const eqr = await post({ action: 'EQUIPMENT', date: D, driver_id: alphaD.driver_id, hsf_wheelbarrow: true, hsf_strap: false, note: 'his own is in the shop' });
ok('recorded: this driver has HSF\'s wheelbarrow on this date', eqr.status === 200 && eqr.data.equipment.hsf_wheelbarrow === true, eqr.data);
const pe = await pk();
ok('the group draft says it for him (in his own block, as only what changed), Lyle\'s too', pe.packets.DRIVER_GROUP.draft && pe.packets.DRIVER_GROUP.draft.changes_only === true &&
  new RegExp('^' + alphaD.first_name + ': at the barn [^\\n]*\\nUsing HSF\'s wheelbarrow today\\.$', 'm').test(pe.packets.DRIVER_GROUP.draft.text) &&
  pe.packets.LYLE.draft.text.includes(alphaD.first_name + ' has HSF\'s wheelbarrow today'), pe.packets.DRIVER_GROUP.draft);
eq('the sent text, which did not have the exception, is STALE, NEW PLAN: the old record is kept, the new draft is NOT SENT', [pe.packets.DRIVER_GROUP.state, pe.packets.DRIVER_GROUP.previous_sent !== null, pe.packets.DRIVER_GROUP.sent, pe.all_sent], ['STALE_NEW_PLAN', true, null, false]);
ok('the exception is stored for that date and driver only', sql(`SELECT hsf_wheelbarrow || hsf_strap || '|' || note FROM day_packet_equipment WHERE delivery_date = ${lit(D)} AND driver_id = ${lit(alphaD.driver_id)}`) === '10|his own is in the shop' &&
  Number(sql(`SELECT COUNT(*) FROM day_packet_equipment WHERE driver_id = ${lit(alphaD.driver_id)} AND delivery_date <> ${lit(D)}`)) === 0);
const clearedEq = await post({ action: 'EQUIPMENT', date: D, driver_id: alphaD.driver_id, hsf_wheelbarrow: false, hsf_strap: false });
const pc = await pk();
eq('toggling it off removes the record, and the words that were sent are SENT again (a change undone)', [clearedEq.status, pc.packets.DRIVER_GROUP.state, pc.all_sent], [200, 'SENT', true]);
eq('an unknown driver is refused', (await post({ action: 'EQUIPMENT', date: D, driver_id: 'drv_nope', hsf_strap: true })).status, 404);

console.log('\n== WEATHER: optional, never blocks, never makes a sent text stale ==');
const wr = await post({ action: 'WEATHER', date: D, line: 'Light rain after 2 PM, bring dark gear' });
const pw = await pk();
ok('the line ends both drafts', wr.status === 200 && wr.data.weather_line && pw.weather_line === 'Light rain after 2 PM, bring dark gear', wr.data);
eq('and the sent packets stay SENT', [pw.packets.DRIVER_GROUP.state, pw.packets.LYLE.state, pw.all_sent], ['SENT', 'SENT', true]);
await post({ action: 'WEATHER', date: D, line: '' });
eq('an empty line removes it', (await pk()).weather_line, null);

console.log('\n== THE PLAN CHANGES AFTER IT WAS SENT: STALE, NEW PLAN, regenerated, never auto-sent ==');
const fpSentG = p1.packets.DRIVER_GROUP.fingerprint;
/* Re-time Beta's departure in the stored approved plan version, the way a re-sent repair would. */
const oldPlan = sql(`SELECT plan_json FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`);
const edited = JSON.parse(oldPlan);
const aBeta = edited.find((x) => (x.driver_id || x.driverId) === BETA.id) || edited[0];
const oldBarn = aBeta.starts_at_barn;
aBeta.starts_at_barn = oldBarn === '9:10 AM' ? '9:25 AM' : '9:10 AM';
const upd = sql(`UPDATE plan_versions SET plan_json = ${lit(JSON.stringify(edited))} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${planVersion}`);
if (upd === 'SQL_ERROR') {
  console.log('NOTE could not edit the stored plan in this database; the plan-change part is covered by the pure states above');
} else {
  const ps = await pk();
  eq('the sent plan\'s time changed: the group text is STALE, NEW PLAN', ps.packets.DRIVER_GROUP.state, 'STALE_NEW_PLAN');
  ok('the old record is exactly what was sent, and is not rewritten', ps.packets.DRIVER_GROUP.previous_sent.fingerprint === fpSentG &&
    sql(`SELECT sent_text FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`).endsWith('See you there.'));
  ok('the regenerated draft carries the new time, is NOT SENT, and was not sent for anyone', ps.packets.DRIVER_GROUP.draft.text.includes(toldClockFromPlan(aBeta.starts_at_barn)) && !ps.packets.DRIVER_GROUP.draft.text.includes(oldBarn + ', out') &&
    Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`)) === 1);
  eq('and the day is not "all sent" while a stale text is on file', ps.all_sent, false);
  const gen = await post({ action: 'GENERATE', date: D });
  ok('GENERATE stores the new draft (idempotent) and sends nothing', gen.status === 200 && gen.data.packets.DRIVER_GROUP.draft.persisted === true &&
    Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'NOT_SENT' AND superseded_at IS NULL`)) === 1, gen.data.stored);
  const gen2 = await post({ action: 'GENERATE', date: D });
  eq('asking again stores nothing more', gen2.data.stored, 0);
  const redo = await post({ action: 'SENT', date: D, kind: 'DRIVER_GROUP', fingerprint: gen.data.packets.DRIVER_GROUP.draft.fingerprint });
  eq('the person sends the new text and says so: a second SENT record, the first untouched', [redo.status, Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`))], [200, 2]);
  eq('now the group text is SENT again (for the new plan)', (await pk()).packets.DRIVER_GROUP.state, 'SENT');
  sql(`UPDATE plan_versions SET plan_json = ${lit(oldPlan)} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${planVersion}`);
}

console.log('\n== AN ORDER ADDED AFTER SEND: the day moved and the new routes are not sent ==');
await order('late', 7);
const pl = await pk();
eq('PLAN CHANGED, no draft offered, nothing copyable', [pl.status, pl.packets.DRIVER_GROUP.state, pl.packets.DRIVER_GROUP.draft, pl.all_sent], ['PLAN_CHANGED', 'PLAN_CHANGING', null, false]);
const blocked = await post({ action: 'SENT', date: D, kind: 'LYLE', fingerprint: 'x' });
eq('and I SENT IT is refused while the day is changing', [blocked.status, blocked.data.error.code], [409, 'PLAN_CHANGING']);
const none = await pk('2030-01-02');
eq('a date with no sent routes has no packet', none.status, 'NO_ROUTES');

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
