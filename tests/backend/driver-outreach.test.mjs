/* DO1 — SOFT AVAILABILITY, REAL WORK OFFERS, FAST RESPONSE CAPTURE (2026-09-22).
 *
 * Outreach sits downstream of the P3 staffing engine and never solves anything itself. This suite
 * proves the rules twice: against constructed staffing answers (so each rule is pinned exactly),
 * and against the real engine on a real schema in memory (so the answers flow into planning).
 *
 *   node tests/backend/driver-outreach.test.mjs
 */
import { readFileSync } from 'node:fs';
import { freshDb, ins } from './_memory-db.mjs';
import { staffingDecision } from '../../functions/_lib/staffing-decision.mjs';
import { storedDecision, staffingFingerprint, staleStaffingDays } from '../../functions/_lib/staffing-refresh.mjs';
import { buildView, outreachView, recordOutreach, syncOutreachObligations, commitmentFindings,
         statusOf, OUTREACH_POLICY } from '../../functions/_lib/outreach.mjs';
import { groupAskText } from '../../functions/_lib/availability-state.mjs';
import { readAvailability } from '../../functions/_lib/availability-words.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* ------------------------------------------------------------ constructed answers (pure) */
const DAY = '2031-05-17', TODAY = '2031-05-12';
const drv = (id, name, extra = {}) => ({ id, display_name: name, phone: '(555) 010-' + id.slice(-4).padStart(4, '0'), preferred_group: 1, role: 'DRIVER', training_status: 'READY', active: 1, ...extra });
const DRIVERS = [drv('d_lowell', 'Lowell Hargrove'), drv('d_bowman', 'Bowman Jolliffe'), drv('d_sawyer', 'Sawyer Jolliffe'),
  drv('d_colby', 'Colby Bodkin'), drv('d_warrick', 'William Smith')];
const work = (s, e, paid, reloads = 0) => ({ starts_at: s, ends_at: e, paid_minutes: paid, pay_cents: Math.round(paid / 60 * 1600), deliveries: 2, reloads });
const bench = (id, extra = {}) => ({ driver_id: id, name: DRIVERS.find((d) => d.id === id).display_name, answer: 'NOT_ASKED',
  preferred: true, truck_basis: 'RECORDED', past_routes: 3, solved: true, keeps_every_promise_with: true, work: null, ...extra });
const view = (decision, { avail = [], offers = [], choice = null, fresh = true, routes = [] } = {}) =>
  buildView({ date: DAY, today: TODAY, now: Date.parse(TODAY + 'T15:00:00Z'), staffing: { decision, fresh, computed_at: 'x' },
    avail, offers, drivers: DRIVERS, routes, choice, trucks: [{ driver_id: 'd_lowell', capacity_evidence: 'OBSERVED' }] });
const cand = (v, id) => v.candidates.find((c) => c.driver_id === id);

console.log('\n== 1. GETTING TIGHT → a soft ask, no work promised ==');
{
  const d = { date: DAY, state: 'ENOUGH', confirmed: 1, words: { headline: 'STAFFING READY' }, tightness: { tight: true, tightest: 'JUNIOR' },
    ask: [], bench: [bench('d_lowell'), bench('d_bowman'), bench('d_sawyer')], crew_work: { d_warrick: work('8:00 AM', '1:00 PM', 300) } };
  const v = view(d, { avail: [{ driver_id: 'd_warrick', response: 'YES' }] });
  const soft = v.candidates.filter((c) => c.outreach_type === 'SOFT_ASK');
  eq('two soft asks, a bench not a blast', soft.map((c) => c.first), ['Lowell', 'Bowman']);
  /* operator-release-b-1: the per-driver ask draft is deleted. Asking is the ONE group text (group_round), not a text per person. */
  ok('  no per-driver ask text exists (the one group text asks everybody)', soft.every((c) => !('message' in c) && !('ask_text' in c)), soft[0]);
  eq('Lyle reads the answer, not the texts', v.lyle, 'Staffing ready · 1 confirmed · getting tight, line up a backup.');
}

console.log('\n== 2. REQUIRED → a real work offer from the plan ==');
{
  const d = { date: DAY, state: 'REQUIRED', confirmed: 0, required_more: 1, words: { headline: 'FIND 1 MORE DRIVER' },
    ask: [{ driver_id: 'd_lowell', name: 'Lowell Hargrove', work: work('9:00 AM', '2:08 PM', 310), truck_basis: 'RECORDED' }],
    fewest_added: ['d_lowell'], fewest_work: { d_lowell: work('9:00 AM', '2:08 PM', 310) }, bench: [bench('d_lowell')] };
  const v = view(d);
  const l = cand(v, 'd_lowell');
  eq('Lowell gets a WORK OFFER', l.outreach_type, 'WORK_OFFER');
  ok('  with no per-driver offer draft (the group text asks; the plan’s own shift is the work shown below)', !('message' in l) && l.work.starts === '9:00 AM' && l.work.ends === '2:08 PM', l);
  ok('  with paid time, pay and the truck shown to Bray as estimates', l.work.paid_words === '5h 10m' && l.work.pay_cents === 8267 &&
     l.work.estimated === true && l.truck === 'OBSERVED', l.work);
  eq('Lyle: how many, how many confirmed, and whose move', v.lyle, '1 driver needed · 0 confirmed · Asking 1 driver.');
}

console.log('\n== 2b. OS1 review S2: a swap does not overstate headcount ==');
{
  const swap = (mode) => ({ date: DAY, state: 'REQUIRED', mode, confirmed: 2, required_more: 1, words: { headline: 'DECIDE: KEEP LOWELL?' },
    swap: { in: ['Conrad Vale'], out: ['Lowell Hargrove'], in_n: 1, out_n: 1 }, replaces: ['d_lowell'],
    ask: [{ driver_id: 'd_bowman', name: 'Bowman Jolliffe', work: work('9:00 AM', '2:08 PM', 310), truck_basis: 'RECORDED' }],
    fewest_added: ['d_bowman'], fewest_work: { d_bowman: work('9:00 AM', '2:08 PM', 310) }, bench: [bench('d_bowman')] });
  eq('KEEP_OR_RELEASE, one in for one out: the day needs 2 drivers, not 3', view(swap('KEEP_OR_RELEASE')).needed, 2);
  eq('REPLACE, one in for one out: 2 as well', view(swap('REPLACE')).needed, 2);
  ok('  and Lyle\'s line says 2', /^2 drivers needed/.test(view(swap('KEEP_OR_RELEASE')).lyle), view(swap('KEEP_OR_RELEASE')).lyle);
  eq('an ordinary ADD still adds: 2 confirmed + 1 more = 3', view({ ...swap('ADD'), swap: null, replaces: [] }).needed, 3);
}

console.log('\n== 3. SUGGESTED → nobody is contacted until Bray chooses ==');
{
  const d = { date: DAY, state: 'SUGGESTED', confirmed: 1, optimal_more: 1, saves_cents: 1400, words: {}, best_added: ['d_bowman'],
    best_work: { d_bowman: work('8:00 AM', '11:30 AM', 210) }, ask: [{ driver_id: 'd_bowman', work: work('8:00 AM', '11:30 AM', 210) }],
    bench: [bench('d_bowman')] };
  eq('no work offer before the choice', cand(view(d), 'd_bowman').outreach_type, 'NONE');
  ok('  the economics are shown to Bray instead', view(d).choices.suggested && view(d).choices.suggested.saves_cents === 1400);
  eq('after Bray chooses it, the offer is drafted', cand(view(d, { choice: { option: 'SUGGESTED' } }), 'd_bowman').outreach_type, 'WORK_OFFER');
}

console.log('\n== 4. RESILIENCE → no outreach until Bray selects it ==');
{
  const d = { date: DAY, state: 'ENOUGH', confirmed: 1, words: {}, bench: [bench('d_sawyer')],
    resilience: { recommended: { key: 'Sawyer Jolliffe', added: ['d_sawyer'], extra_cents: 600, premium_pct: 4.1,
      benefits: ['removes 1 reload'], work: { d_sawyer: work('10:00 AM', '1:00 PM', 180) } } } };
  eq('the better-prepared plan contacts nobody by itself', cand(view(d), 'd_sawyer').outreach_type, 'NONE');
  ok('  it shows the extra cost and what it buys', view(d).choices.resilience.extra_cents === 600 &&
     /reload/.test(view(d).choices.resilience.benefits[0]));
  eq('chosen, the offer is drafted', cand(view(d, { choice: { option: 'RESILIENCE' } }), 'd_sawyer').outreach_type, 'WORK_OFFER');
}

console.log('\n== 13. LOWELL "all day" → no invented shift until a route exists ==');
{
  const d = { date: DAY, state: 'ENOUGH', confirmed: 1, words: {}, tightness: { tight: true }, bench: [bench('d_lowell')] };
  const l = cand(view(d, { avail: [{ driver_id: 'd_lowell', response: 'MAYBE', soft_level: 'AVAILABLE', note: 'available for the day',
    responded_at: TODAY + 'T12:00:00Z' }] }), 'd_lowell');
  eq('Lowell is SOFT AVAILABLE — could work, not booked', l.status, 'SOFT_AVAILABLE');
  eq('  his hours read back honestly', l.available_words, 'said yes, no hours given');
  eq('15. and he is not asked again', l.outreach_type, 'NONE');
  ok('  and nothing carries a shift for him', !l.message && !l.work);
}

console.log('\n== 12. COLBY around 7 PM → not currently usable, and why ==');
{
  const d = { date: DAY, state: 'REQUIRED', confirmed: 0, required_more: 1, words: {}, fewest_added: [],
    bench: [bench('d_colby', { keeps_every_promise_with: false })] };
  const c = cand(view(d, { avail: [{ driver_id: 'd_colby', response: 'MAYBE', soft_level: 'AVAILABLE', requested_start: '18:30',
    estimated_end: '19:30', end_is_hard: 1, note: 'one delivery around 7 PM', responded_at: TODAY + 'T12:00:00Z' }] }), 'd_colby');
  eq('not a full day: the window he gave', c.available_words, '6:30 PM to 7:30 PM (has to be done by then)');
  eq('  NOT CURRENTLY USABLE', c.usable, false);
  ok('  because routes are back at the barn by 7 PM, said as an owner decision', /back at the barn by 7:00 PM/.test(c.unusable) && /owner decision/.test(c.unusable), c.unusable);
  eq('  and no ask', c.outreach_type, 'NONE');
}

console.log('\n== 14. repeated refresh → one outreach card, not many ==');
{
  const { raw, db } = freshDb();
  const ts = '2031-05-12T12:00:00.000Z';
  ins(raw, 'drivers', { id: 'd_lowell', display_name: 'Lowell Hargrove', phone: '(555) 010-0001', active: 1, training_status: 'READY',
    driver_tier: 1, preferred_group: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  const dec = { date: DAY, state: 'REQUIRED', confirmed: 0, required_more: 1, words: { headline: 'FIND 1 MORE DRIVER' },
    fewest_added: ['d_lowell'], fewest_work: { d_lowell: work('9:00 AM', '2:08 PM', 310) }, bench: [bench('d_lowell')] };
  raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')`)
    .run('staffing_fp:' + DAY, JSON.stringify({ fingerprint: await staffingFingerprint(db, DAY), decision: dec }), ts);
  for (let i = 0; i < 10; i++) await syncOutreachObligations(db, DAY, { today: TODAY });
  const cards = raw.prepare(`SELECT * FROM operator_obligations WHERE type = 'DRIVER_OUTREACH' AND completed_at IS NULL`).all();
  eq('one DRIVER_OUTREACH card after ten refreshes', cards.length, 1);
  ok('  and it is Bray’s, like the staffing card it comes from (owner rule 2026-10-11: Bray asks the drivers; was Lyle’s under G, 2026-09-27)', ownerOf({ type: 'OBLIGATION_DRIVER_OUTREACH' }).owner === 'BRAY' &&
     ownerOf({ type: 'OBLIGATION_DAY_STAFFING' }).owner === 'BRAY');

  console.log('\n== 8. the work offer accepted → WORK CONFIRMED, on THAT shift ==');
  const r = await recordOutreach(db, { date: DAY, driver_id: 'd_lowell', action: 'answer', answer: 'YES', said: 'yes', today: TODAY });
  const av = raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = 'd_lowell'`).get();
  eq('YES to the offer is WORK CONFIRMED', r.status, 'WORK_CONFIRMED');
  eq('  on the offered shift, not a generic yes (C)', [av.response, av.requested_start, av.estimated_end], ['YES', '09:00', '14:08']);
  ok('  tied to the exact offer he accepted', !!av.commit_offer_id &&
     raw.prepare(`SELECT answer FROM driver_outreach WHERE id = ?`).get(av.commit_offer_id).answer === 'YES');

  console.log('\n== 17–18. the plan moves under a confirmed driver ==');
  const offers = raw.prepare(`SELECT * FROM driver_outreach`).all();
  const avail = raw.prepare(`SELECT * FROM driver_availability`).all();
  eq('a cheaper plan that no longer uses him is raised, never applied (D)',
     commitmentFindings({ decision: { crew_work: {} }, avail, offers }).map((f) => f.kind), ['WORK_REMOVED']);
  eq('  finishing 40 minutes later than he accepted → reconfirm',
     commitmentFindings({ decision: { crew_work: { d_lowell: work('9:00 AM', '2:48 PM', 350) } }, avail, offers }).map((f) => f.kind), ['FINISH_LATER']);
  eq('  a few minutes of drift is not news',
     commitmentFindings({ decision: { crew_work: { d_lowell: work('9:00 AM', '2:15 PM', 318) } }, avail, offers }).length, 0);
  eq('  a reload he did not accept is raised',
     commitmentFindings({ decision: { crew_work: { d_lowell: work('9:00 AM', '2:10 PM', 312, 1) } }, avail, offers }).map((f) => f.kind), ['RELOAD_ADDED']);
  eq('  thresholds are one policy object', [OUTREACH_POLICY.LATER_FINISH_MIN, OUTREACH_POLICY.MORE_PAID_MIN, OUTREACH_POLICY.LESS_PAID_MIN], [30, 30, 60]);
  /* The plan drops him: Bray gets a card, and his answer is untouched. */
  raw.prepare(`UPDATE operator_settings SET value_json = ? WHERE key = ?`).run(JSON.stringify({ fingerprint: 'stale',
    decision: { ...dec, state: 'ENOUGH', confirmed: 1, required_more: 0, crew_work: {} } }), 'staffing_fp:' + DAY);
  await syncOutreachObligations(db, DAY, { today: TODAY });
  eq('a DRIVER_SHIFT_CHANGED card for Bray', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DRIVER_SHIFT_CHANGED' AND completed_at IS NULL`).get().n, 1);
  eq('  and Lowell is still confirmed', raw.prepare(`SELECT response FROM driver_availability WHERE driver_id = 'd_lowell'`).get().response, 'YES');
  let refused = null;
  try { await recordOutreach(db, { date: DAY, driver_id: 'd_lowell', action: 'withdraw', today: TODAY }); } catch (e) { refused = e.code; }
  eq('  releasing accepted work needs Bray to say so', refused, 'CONFIRM_RELEASE');

  console.log('\n== 19. a confirmed driver changes his plans → actionable, at once ==');
  await recordOutreach(db, { date: DAY, driver_id: 'd_lowell', action: 'answer', answer: 'NO', said: 'something came up', today: TODAY });
  const ch = raw.prepare(`SELECT urgency FROM operator_obligations WHERE type = 'DRIVER_COMMITMENT_CHANGED' AND completed_at IS NULL`).all();
  eq('DRIVER_COMMITMENT_CHANGED raised for Bray', ch.length, 1);
  eq('  and the fingerprint moved, so staffing recomputes (E)', (await staffingFingerprint(db, DAY)) !== 'stale', true);
}

console.log('\n== 8a. the group text, once sent, clears the card (the old per-driver copied/sent flow is deleted) ==');
{
  const { raw, db } = freshDb();
  const ts = '2031-05-12T12:00:00.000Z';
  ins(raw, 'drivers', { id: 'd_lowell', display_name: 'Lowell Hargrove', phone: '(555) 010-0001', active: 1, training_status: 'READY',
    driver_tier: 1, preferred_group: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  const dec = { date: DAY, state: 'REQUIRED', confirmed: 0, required_more: 1, words: { headline: 'FIND 1 MORE DRIVER' },
    fewest_added: ['d_lowell'], fewest_work: { d_lowell: work('9:00 AM', '2:08 PM', 310) }, bench: [bench('d_lowell')] };
  raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')`)
    .run('staffing_fp:' + DAY, JSON.stringify({ fingerprint: await staffingFingerprint(db, DAY), decision: dec }), ts);
  await syncOutreachObligations(db, DAY, { today: TODAY });
  const open = () => raw.prepare(`SELECT summary, detail FROM operator_obligations WHERE type = 'DRIVER_OUTREACH' AND completed_at IS NULL`).all();
  eq('one DRIVER_OUTREACH card before the group text', open().length, 1);
  ok('  that points at the group text, not at a text per driver', /group text/.test(open()[0].summary + open()[0].detail) &&
     !/Offer work to|the text is written|you send it/i.test(open()[0].summary + open()[0].detail), open());
  const sent = await recordOutreach(db, { date: DAY, action: 'group_sent', scope: 'TEAM', today: TODAY });
  eq('I SENT IT for the group text records the team as asked (HSF sent nothing)', [sent.state, sent.message_sent_by_hsf], ['SENT', false]);
  await syncOutreachObligations(db, DAY, { today: TODAY });
  eq('  and the card clears', open().length, 0);
}

console.log('\n== 5–7. soft answers are captured, never assigned ==');
{
  const { raw, db } = freshDb();
  const ts = '2031-05-12T12:00:00.000Z';
  for (const [id, name] of [['d_a', 'Avery A'], ['d_b', 'Blake B'], ['d_c', 'Casey C']]) {
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  }
  await recordOutreach(db, { date: DAY, driver_id: 'd_a', action: 'answer', kind: 'SOFT_ASK', answer: 'YES', said: 'yes, 7-12', today: TODAY });
  const a = raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = 'd_a'`).get();
  eq('5. YES "7-12": CAN DRIVE with the hours, as a hard end', [a.response, a.soft_level, a.requested_start, a.estimated_end, a.end_is_hard],
     ['YES', null, '07:00', '12:00', 1]);
  ok('  and it is not accepted work (no offer behind it)', !a.commit_offer_id && statusOf(a) === 'CAN_DRIVE');
  await recordOutreach(db, { date: DAY, driver_id: 'd_b', action: 'answer', kind: 'SOFT_ASK', answer: 'NO', said: 'can’t', today: TODAY });
  eq('6. soft NO → UNAVAILABLE for the day', raw.prepare(`SELECT response FROM driver_availability WHERE driver_id = 'd_b'`).get().response, 'NO');
  await recordOutreach(db, { date: DAY, driver_id: 'd_c', action: 'answer', kind: 'SOFT_ASK', answer: 'MAYBE', said: 'maybe after football', today: TODAY });
  eq('7. MAYBE stays noncommitted', [raw.prepare(`SELECT response, soft_level FROM driver_availability WHERE driver_id = 'd_c'`).get()].map((x) => [x.response, x.soft_level])[0], ['MAYBE', 'UNSURE']);
  let amb = null;
  try { await recordOutreach(db, { date: DAY, driver_id: 'd_c', action: 'answer', kind: 'SOFT_ASK', answer: 'YES', said: 'one around 7', today: TODAY }); } catch (e) { amb = e.code; }
  eq('"one around 7" asks morning or evening instead of guessing', amb, 'NEEDS_AM_PM');
  await recordOutreach(db, { date: DAY, driver_id: 'd_c', action: 'answer', kind: 'SOFT_ASK', answer: 'YES', said: 'one around 7', am_pm: 'PM', today: TODAY });
  eq('  evening: a narrow 6:30–7:30 PM window, not a day (B)', (({ requested_start: s, estimated_end: e }) => [s, e])(raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = 'd_c'`).get()), ['18:30', '19:30']);
  /* operator-release-b-1: the per-driver 'copied' / 'sent' actions are deleted with the drafts, so there is no way to record a work
     offer text any more; an unknown action is refused. */
  let gone = null;
  try { await recordOutreach(db, { date: DAY, driver_id: 'd_a', action: 'copied', kind: 'WORK_OFFER', text: 'we have work', today: TODAY }); } catch (e) { gone = e.code; }
  eq('a per-driver copied/sent action no longer exists', gone, 'BAD_ACTION');
}

console.log('\n== the real engine: answers flow into planning ==');
{
  const DATE = '2031-05-17', ENV = { HSF_TEST_CONTROLS: '1' }, ts = '2031-05-01T12:00:00.000Z';
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_o', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  let seq = 0;
  const driver = (name) => { const id = 'drv_o' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
    ins(raw, 'trucks', { id: 'trk_o' + seq, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
      model_planning_je: 3.0, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
    return id; };
  const order = (window) => { const id = 'ord_o' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k' + id, customer_name: 'Cust ' + seq, address: seq + ' Oak St, Cumming, GA',
      package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: DATE, planned_date: DATE,
      time_window: window, time_commitment: window, amount_due_cents: 29500, created_at: ts, updated_at: ts, data_mode: 'PRODUCTION', revision: 1, pre_cutover: 0 });
    ins(raw, 'order_items', { id: 'oi_o' + seq, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: ts, updated_at: ts });
    return id; };
  const settle = async () => {
    const d = await staffingDecision(db, ENV, DATE, { syntheticRoad: true });
    raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run('staffing_fp:' + DATE,
      JSON.stringify({ fingerprint: await staffingFingerprint(db, DATE), decision: storedDecision(d) }), ts);
    return d;
  };
  const lowell = driver('Lowell Hargrove'), bowman = driver('Bowman Jolliffe');
  order('9:00am-1:00pm'); order('9:00am-1:00pm');
  let d = await settle();
  eq('nobody confirmed, orders booked → REQUIRED', d.state, 'REQUIRED');
  let v = await outreachView(db, DATE, { today: '2031-05-12' });
  const offered = v.candidates.filter((c) => c.outreach_type === 'WORK_OFFER');
  eq('exactly the drivers the engine says are needed get a work offer', offered.length, d.required_more);
  ok('  each carrying that driver’s own planned shift', offered.every((c) => c.work && c.work.starts && !('message' in c)), offered.map((c) => c.work));

  console.log('\n== 10–11. "available 8–12" and a hard end are what the planner uses ==');
  await recordOutreach(db, { date: DATE, driver_id: lowell, action: 'answer', kind: 'SOFT_ASK', answer: 'MAYBE', said: 'maybe 8-12', today: '2031-05-12' });
  d = await settle();
  const lw = (d.bench || []).find((b) => b.driver_id === lowell);
  ok('Lowell’s what-if never runs past 12:00', !lw || !lw.work || (((w) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(w); let h = Number(m[1]) % 12; if (m[3] === 'PM') h += 12; return h * 60 + Number(m[2]); })(lw.work.ends_at) <= 12 * 60), lw && lw.work);
  ok('  and a MAYBE is never in the confirmed crew (20)', d.confirmed === 0 && !Object.keys(d.crew_work || {}).includes(lowell), d.crew_work);
  const fp1 = await staffingFingerprint(db, DATE);
  await recordOutreach(db, { date: DATE, driver_id: lowell, action: 'answer', kind: 'SOFT_ASK', answer: 'MAYBE', said: 'maybe 8-11', today: '2031-05-12' });
  ok('11. a changed hard end changes the staffing fingerprint → recompute', (await staffingFingerprint(db, DATE)) !== fp1);

  console.log('\n== 9. a declined offer → staffing recomputes without him ==');
  v = await outreachView(db, DATE, { today: '2031-05-12' });
  const target = v.candidates.find((c) => c.outreach_type === 'WORK_OFFER');
  if (target) {
    await recordOutreach(db, { date: DATE, driver_id: target.driver_id, action: 'answer', kind: 'WORK_OFFER', answer: 'NO', said: 'no', today: '2031-05-12' });
    d = await settle();
    ok('  he is never asked again for the same need', !(d.ask || []).some((a) => a.driver_id === target.driver_id) &&
       !(d.bench || []).some((b) => b.driver_id === target.driver_id));
  } else ok('  (no offer to decline)', false, v.candidates);

  console.log('\n== 16. a confirmed crew and a new order: the plan keeps them ==');
  const d2 = await settle();
  const offerNow = (await outreachView(db, DATE, { today: '2031-05-12' })).candidates.find((c) => c.outreach_type === 'WORK_OFFER');
  if (offerNow) {
    await recordOutreach(db, { date: DATE, driver_id: offerNow.driver_id, action: 'answer', kind: 'WORK_OFFER', answer: 'YES', today: '2031-05-12' });
    order('10:00am-2:00pm');
    const d3 = await settle();
    ok('the confirmed driver is still in the cheapest plan after a new order', Object.keys(d3.crew_work || {}).includes(offerNow.driver_id) &&
       !!(d3.crew_work || {})[offerNow.driver_id], d3.crew_work);
    const vv = await outreachView(db, DATE, { today: '2031-05-12' });
    eq('  and his status is WORK CONFIRMED', vv.candidates.find((c) => c.driver_id === offerNow.driver_id).status, 'WORK_CONFIRMED');
  } else ok('(an offer should exist)', false, d2.state);
}

console.log('\n== an answer kept before DO1 (fingerprint, no decision) is worked out again ==');
{
  const { raw, db } = freshDb();
  const ts = '2031-05-12T12:00:00.000Z';
  const fp = await staffingFingerprint(db, DAY);
  raw.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')`)
    .run('staffing_fp:' + DAY, JSON.stringify({ fingerprint: fp, state: 'ENOUGH', computed_at: ts }), ts);
  const before = (await staleStaffingDays(db, { today: TODAY, include: [DAY] })).stale.map((s) => s.date);
  ok('a pre-DO1 answer with an unchanged fingerprint still reads as stale', before.includes(DAY), before);
  raw.prepare(`UPDATE operator_settings SET value_json = ? WHERE key = ?`)
    .run(JSON.stringify({ fingerprint: fp, state: 'ENOUGH', computed_at: ts, decision: { date: DAY, state: 'ENOUGH' } }), 'staffing_fp:' + DAY);
  const after = (await staleStaffingDays(db, { today: TODAY, include: [DAY] })).stale.map((s) => s.date);
  ok('  and once a decision is kept, it is current again', !after.includes(DAY), after);
}

console.log('\n== what HSF never does ==');
{
  const src = readFileSync(new URL('../../functions/_lib/outreach.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('H. outreach never sends a message', !/sendSms|twilio|fetch\(|communication_events/i.test(src));
  ok('I. the group ask never says there is work, and gives three ways to answer', !/we have work/i.test(groupAskText({ date: DAY, scope: 'TEAM' })) &&
     /Reply YES \(all day\), YES with your hours, or NO\./.test(groupAskText({ date: DAY, scope: 'TEAM' })));
  ok('   and neither group text has an em dash', !/—/.test(groupAskText({ date: DAY, scope: 'TEAM' }) + groupAskText({ date: DAY, scope: 'EVERYONE' })));
  ok('   and the per-driver drafts are gone from the module', !/softAskText|workOfferText|ask_text/.test(src));
  eq('the reader never invents hours for "all day"', ((r) => [r.start, r.end, r.whole_day])(readAvailability('all day')), [null, null, true]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
