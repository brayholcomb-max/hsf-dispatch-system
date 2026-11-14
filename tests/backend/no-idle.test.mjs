/* NO DRIVER WAITING AROUND (no-idle-1, Operator 5.0H.167.0 / Driver 4.35.0 / hsf-driver-v112, migration 0119; owner 2026-11-07).
 *
 * Bray: "I do not want a driver to ever be waiting around. This should never, ever happen." Saturday 11/7, plan v9:
 * Conrad Halvard finished Patrick about 2:13 PM and had nothing until Dan at 5:00 PM, because Dan's time_commitment said
 * 5:00pm-6:30pm, the window HSF had told him; Dan had only asked for "tomorrow evening". Everything here runs against
 * every migration in memory, with the real loadInputs, planner and handlers:
 *
 *   1. "not after 3 PM" is a deadline (it was read as "after 3 PM"), and a range with it keeps the range up to it
 *   2. idle is a plan fact: minutes parked per driver and per stop, every wait over 15 min in words with the fixes
 *      (ask for earlier, another driver, a later order), and the objective prices it (past a 15-minute grace)
 *   3. two windows, never confused: what the customer ASKED (form or their words, quote, hard or flexible) and what HSF
 *      TOLD them (the day-before text), on the order and to the planner; a flexible ask plus a told window lets the plan
 *      arrive early as an ask, with no wait; a hard ask is the time the planner holds; the day-before range stays wide
 *   4. the driver's "Ask to come early": the ready text's facts reach the phone, the two taps are recorded once, and a
 *      YES moves that stop's told window
 *   5. the read-only what-if: a later start, a driver added, a stop moved, an order added; new times, limit checks,
 *      idle, the diff against the approved day; and NOTHING is written
 *   6. a "who delivers it" pin the planner cannot keep says why (NOT_KEPT with the physical reason)
 *
 *   node tests/backend/no-idle.test.mjs */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ins } from './_memory-db.mjs';
import { conradDay, DATE, TS, matrix } from './_no-idle-day.mjs';
import { parseCommitment, commitmentInterval } from '../../functions/_lib/commitments.mjs';
import { timeWindowsView, toldFor, provenanceOf, formWindowOf, isFlexibleDefaultWindow, hardCommitmentText, planningWindowsOf } from '../../functions/_lib/time-windows.mjs';
import { promiseWindow } from '../../functions/_lib/day-before.mjs';
import { durationWords } from '../../functions/_lib/optimizer/idle-report.mjs';
import { addPullForward } from '../../functions/_lib/idle-fill.mjs';
import { whatIf, readOnlyDb } from '../../functions/_lib/what-if.mjs';
import { planWithPins, notKeptWords as planWithPinsWords } from '../../functions/_lib/route-pins.mjs';
import { whyPinNotKept } from '../../functions/_lib/optimizer/why-unplaced.mjs';
import { recommendPlan, buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { computeInputHash } from '../../functions/_lib/day-commit.mjs';
import { onRequestGet as orderGet } from '../../functions/api/operator/orders/[orderId].js';
import { onRequestPut as windowsPut, onRequestGet as windowsGet } from '../../functions/api/operator/orders/[orderId]/time-windows.js';
import { onRequestPost as whatIfPost } from '../../functions/api/operator/plan/what-if.js';
import { onRequestPost as onTimePost } from '../../functions/api/driver/on-time.js';
import { onRequestGet as routeGet } from '../../functions/api/driver/route/current.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const ADMIN = 'test-admin';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const call = async (fn, env, path, { token = ADMIN, body = null, method = null, params = {} } = {}) => {
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, body: j, data: (j && (j.data || j)) || null };
};
const counts = (raw) => {
  const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
  return Object.fromEntries(tables.map((t) => [t.name, raw.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get().n]));
};
const dan = (plan) => { for (const a of plan.assignments) for (const s of a.stops) if (/Dan/.test(s.customer_name)) return { a, s }; return null; };

console.log('\n== 1. "not after 3 PM" is a deadline ==');
{
  const c = parseCommitment('not after 3 PM');
  eq('"not after 3 PM": done by 3:00 PM (it was read as AFTER 3)', [c.kind, c.deadlineMinutes, c.earliestMinutes], ['BEFORE', 900, null]);
  eq('  "Not later than 2:30pm" too', [parseCommitment('Not later than 2:30pm').kind, parseCommitment('Not later than 2:30pm').deadlineMinutes], ['BEFORE', 870]);
  const r = commitmentInterval('8am-6pm, not after 3pm');
  eq('"8am-6pm, not after 3pm": 8:00 AM to 3:00 PM, kept by the FINISH (it cut the 8-6 out of the day)',
    [r.intervals, r.measures], [[{ start: 480, end: 900 }], 'FINISH']);
  eq('"after 1pm, not after 5pm": 1:00 to 5:00 PM', commitmentInterval('after 1pm, not after 5pm').intervals, [{ start: 780, end: 1020 }]);
  eq('  unchanged: "not before 11" is still an earliest, "after 3pm" still after 3', [parseCommitment('not before 11').kind,
    parseCommitment('not before 11').earliestMinutes, parseCommitment('after 3pm').kind], ['AFTER', 660, 'AFTER']);
}

console.log('\n== 2. idle is a plan fact, and the objective prices it ==');
{
  const d = conradDay();
  const { plan, input } = await d.plan();
  const x = dan(plan);
  ok('Conrad carries Patrick and Dan', x && x.a.driver_name === 'Conrad Shape' && x.a.stops.length === 2, plan.assignments);
  ok('  Dan is planned at 5:00 PM, after a wait the plan states (planned_wait_min)', x.s.planned_arrival === '5:00 PM' && x.s.planned_wait_min > 15, x.s);
  eq('  the driver’s idle minutes are on his assignment', x.a.idle_minutes, x.s.planned_wait_min);
  ok('  and the plan says when he could have been there', Number.isFinite(x.s.ready_at_min) && x.s.ready_at_min === 1020 - x.s.planned_wait_min, x.s);
  const idle = plan.idle;
  eq('plan.idle: total, per driver', [idle.total_minutes, idle.by_driver.map((r) => [r.driver_name, r.idle_minutes])],
    [x.s.planned_wait_min, [['Conrad Shape', x.s.planned_wait_min]]]);
  const g = idle.gaps[0] || {};
  eq('  one wait over 15 min, in the owner’s words', g.says, 'Conrad waits ' + durationWords(x.s.planned_wait_min) + ' before Dan Price');
  ok('  with when he is free and when the window opens', /is free from about \d+:\d\d [AP]M/.test(g.detail) && g.until === '5:00 PM', g);
  const ask = (g.fixes || []).find((f) => f.kind === 'ASK_EARLIER');
  ok('  fix 1: ask Dan for earlier, at a quarter hour he can make', ask && ask.at_min % 15 === 0 && ask.at_min >= g.ready_min && ask.at_min < 1020 &&
    /^Ask Dan Price if Conrad can come around \d+:\d\d [AP]M instead of 5:00 PM\./.test(ask.says), ask);
  eq('  a minute penalty past the 15-minute grace is in the objective', [defaultAssumptions().idlePenaltyPerMinute,
    defaultAssumptions().idleGraceMinutes, idle.priced.penalty_dollars], [1, 15, Math.max(0, x.s.planned_wait_min - 15)]);
  eq('durationWords: 2 h 47 min / 45 min / 1 h', [durationWords(167), durationWords(45), durationWords(60)], ['2 h 47 min', '45 min', '1 h']);

  /* The same day with the penalty off waits longer: the objective is what moves the plan. */
  const ord = [{ key: 'PATRICK', name: 'Patrick Shape', window: '1:00pm-2:30pm' }, { key: 'DAN', name: 'Dan Price', window: '5:00pm-6:30pm' },
    { key: 'ELLEN', name: 'Ellen Shape', window: '12:00pm-6:00pm' }, { key: 'FRED', name: 'Fred Shape', window: '12:00pm-6:00pm', pkg: 'SOPHOMORE' }];
  const off = (await conradDay({ orders: ord }).plan({ idlePenaltyPerMinute: 0 })).plan;
  const on = (await conradDay({ orders: ord }).plan()).plan;
  ok('a busier day: with idle priced the plan waits less (' + off.idle.total_minutes + ' -> ' + on.idle.total_minutes + ' min), same customers served',
    on.idle.total_minutes < off.idle.total_minutes && on.unassigned.length === off.unassigned.length, [off.idle, on.idle]);
  ok('  and it is no longer than the unpriced day', on.objective.paid_minutes <= off.objective.paid_minutes + 1e-6, [off.objective, on.objective]);

  /* Another driver who would wait less: offered as a fix, never applied by itself. */
  const two = conradDay({ withWarrick: true, orders: [{ key: 'PATRICK', name: 'Patrick Shape', window: '1:00pm-2:30pm' },
    { key: 'DAN', name: 'Dan Price', window: '5:00pm-6:30pm' }] });
  const p2 = (await two.plan()).plan;
  ok('two drivers, two customers: nobody waits more than 15 minutes', !(p2.idle.gaps || []).length, p2.idle);

  /* A later order that could fill the wait (plan.js adds it; the planner cannot see other days). */
  ins(d.raw, 'orders', { id: 'ord_idle_LATER', canonical_key: 'kidle-later', customer_name: 'Gina Later', phone: '(555) 010-0149',
    address: '499 Invented Idle Way, Cumming, GA', package: 'SOPHOMORE', service: 'STACKED', order_status: 'ACKNOWLEDGED',
    requested_date: '2031-11-14', amount_due_cents: 10900, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  const withFill = await addPullForward(d.db, DATE, JSON.parse(JSON.stringify({ idle: { gaps: [{ ...g, minutes: 120 }] } })));
  const pf = (withFill.idle.gaps[0].fixes || []).find((f) => f.kind === 'PULL_FORWARD');
  ok('fix 3: a later day’s order that fits the wait, as a question', pf && pf.candidates[0].order_id === 'ord_idle_LATER' &&
    /Gina Later’s Sophomore \(Fri, Nov 14\)/.test(pf.says) && /ask if today works/.test(pf.says), pf);
}

console.log('\n== 3. two windows per order, never confused ==');
{
  const d = conradDay({ orders: [{ key: 'PATRICK', name: 'Patrick Shape', window: '1:00pm-2:30pm', form: '1:00pm-2:30pm' },
    { key: 'DAN', name: 'Dan Price', window: '5:00pm-6:30pm', form: '8:00am-6:00pm' }] });
  const env = { HSF_DB: d.db, HSF_OPERATOR_TOKEN: ADMIN };
  /* What Dan was TOLD: the day-before text, 5:00-6:30 PM. */
  ins(d.raw, 'customer_message_snapshots', { communication_id: 'com_dan', order_id: d.ids.DAN, route_stop_id: null, route_id: null,
    route_version: 1, driver_id: 'd_conrad', driver_first_name: 'Conrad', delivery_date: DATE, range_start_min: 1020, range_end_min: 1110,
    planned_arrival_min: 1020, sent_at: TS, created_at: TS });
  const pat = await call(orderGet, env, '/api/operator/orders/' + d.ids.PATRICK, { params: { orderId: d.ids.PATRICK } });
  eq('Patrick: asked for 1:00-2:30 PM on his form; planned against the form', [pat.data.time_windows.asked.words, pat.data.time_windows.asked.source,
    pat.data.time_windows.planned_against.provenance, pat.data.time_windows.question], ['1:00 PM–2:30 PM', 'FORM', 'FORM', null]);
  const before = (await call(orderGet, env, '/api/operator/orders/' + d.ids.DAN, { params: { orderId: d.ids.DAN } })).data.time_windows;
  eq('Dan: his form said 8-6, HSF told him 5:00-6:30 PM, and the order holds 5:00-6:30 typed by somebody',
    [before.asked.words, before.told.words, before.told.source, before.planned_against.words, before.planned_against.provenance],
    ['8:00 AM–6:00 PM', '5:00 PM–6:30 PM', 'DAY_BEFORE_TEXT', '5:00 PM–6:30 PM', 'UNKNOWN']);
  eq('  the owner’s question, asked in words', before.question,
    'Is 5:00 PM–6:30 PM what Dan asked for, or what HSF told them? HSF plans it as a hard time until you say.');
  const hashBefore = await computeInputHash(d.db, DATE);

  const p0 = (await d.plan()).plan;
  const x0 = dan(p0);
  ok('before: Dan at 5:00 PM after a wait, told window carried on the stop', x0.s.planned_arrival === '5:00 PM' && x0.s.planned_wait_min > 15 &&
    x0.s.told_window && x0.s.told_window.words === '5:00 PM–6:30 PM', x0.s);

  /* The unreadable is refused in words; nothing written. */
  const bad = await call(windowsPut, env, '/api/operator/orders/' + d.ids.DAN + '/time-windows', { method: 'PUT', params: { orderId: d.ids.DAN },
    body: { kind: 'ASKED', text: 'when the moon is up', firmness: 'FLEXIBLE', source: 'CUSTOMER_TEXT' } });
  eq('a flexible ask HSF cannot read is refused (400), nothing saved', [bad.status, d.raw.prepare(`SELECT COUNT(*) AS n FROM order_time_windows`).get().n], [400, 0]);
  const noFirm = await call(windowsPut, env, '/api/operator/orders/' + d.ids.DAN + '/time-windows', { method: 'PUT', params: { orderId: d.ids.DAN },
    body: { kind: 'ASKED', text: 'evening', source: 'CUSTOMER_TEXT' } });
  eq('  hard or flexible must be said', noFirm.status, 400);

  /* Bray records what Dan really asked: "tomorrow evening", flexible. */
  const put = await call(windowsPut, env, '/api/operator/orders/' + d.ids.DAN + '/time-windows', { method: 'PUT', params: { orderId: d.ids.DAN },
    body: { kind: 'ASKED', text: 'evening', firmness: 'FLEXIBLE', source: 'CUSTOMER_TEXT', quote: 'Tomorrow evening works, nobody is home to pay before then' } });
  eq('recording what Dan asked: 200', put.status, 200);
  const tw = put.data.time_windows;
  eq('  asked: the evening (not before 4:00 PM), flexible, his text, his words', [tw.asked.words, tw.asked.firmness, tw.asked.source, tw.asked.quote],
    ['the evening (not before 4:00 PM)', 'FLEXIBLE', 'CUSTOMER_TEXT', 'Tomorrow evening works, nobody is home to pay before then']);
  eq('  told stays the day-before text, a soft promise', tw.told.words, '5:00 PM–6:30 PM');
  eq('  planned against: the 4:00 PM floor only (owner default: evening = hard floor at 4, a preference after), as asked, no question',
    [tw.planned_against.words, tw.planned_against.provenance, tw.hard_or_flexible, tw.question], ['after 4:00 PM', 'ASKED', 'FLEXIBLE', null]);
  const row = d.raw.prepare(`SELECT time_commitment, time_window, revision FROM orders WHERE id = ?`).get(d.ids.DAN);
  eq('  the order\u2019s hard time becomes the floor, through the ordinary edit (revision moved)', [row.time_commitment, row.time_window, row.revision > 0],
    ['after 4:00pm', 'after 4:00pm', true]);
  eq('  the ask row keeps what it replaced', d.raw.prepare(`SELECT replaced_commitment, kind FROM order_time_windows`).get(),
    { replaced_commitment: '5:00pm-6:30pm', kind: 'ASKED' });
  ok('  an open plan goes stale (the ask is planner input)', (await computeInputHash(d.db, DATE)) !== hashBefore);
  const audit = d.raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ORDER_TIME_ASKED_RECORDED'`).get().n;
  eq('  audited', audit, 1);

  const p1 = (await d.plan()).plan;
  const x1 = dan(p1);
  ok('after: Dan is planned at or after the 4:00 PM floor, before the told 5:00 PM, with no long wait', x1.s.planned_wait_min <= 15 &&
    x1.s.planned_arrival_min >= 960 && x1.s.planned_arrival_min < 1020, x1.s);
  ok('  and plan.asks names it: before what he was told, an ask', (p1.asks || []).some((q) => q.order_id === d.ids.DAN && q.kind === 'EARLY_VS_TOLD' &&
    /before the 5:00 PM\u20136:30 PM they were told/.test(q.says)), p1.asks);
  ok('  arriving before the told window: an ask (early_vs_told_min), never a promise', x1.s.early_vs_told_min > 0 && x1.s.late_vs_told_min === null, x1.s);
  ok('  and the 2.5-hour wait is gone from the plan', !(p1.idle.gaps || []).length && p1.idle.total_minutes <= 15, p1.idle);

  /* A HARD ask is the time the planner holds. */
  const hard = await call(windowsPut, env, '/api/operator/orders/' + d.ids.DAN + '/time-windows', { method: 'PUT', params: { orderId: d.ids.DAN },
    body: { kind: 'ASKED', text: 'after 4pm', firmness: 'HARD', source: 'CALL' } });
  eq('a hard "after 4pm": stored in the planner’s shape and planned against as asked', [hard.status,
    d.raw.prepare(`SELECT time_commitment FROM orders WHERE id = ?`).get(d.ids.DAN).time_commitment, hard.data.time_windows.planned_against.provenance],
    [200, 'after 4:00pm', 'ASKED']);
  const p2 = (await d.plan()).plan;
  ok('  Dan is planned at or after 4:00 PM', dan(p2).s.planned_arrival_min >= 960, dan(p2).s);
  const g = await call(windowsGet, env, '/api/operator/orders/' + d.ids.DAN + '/time-windows', { params: { orderId: d.ids.DAN } });
  eq('  GET says the same', g.data.time_windows.asked.words, 'after 4:00 PM');

  /* What was TOLD by hand, recorded. */
  const told = await call(windowsPut, env, '/api/operator/orders/' + d.ids.PATRICK + '/time-windows', { method: 'PUT', params: { orderId: d.ids.PATRICK },
    body: { kind: 'TOLD', text: '1:00pm-3:00pm', date: DATE, source: 'CALL' } });
  eq('a told window from a call: kept as told, not as a hard time', [told.status, told.data.time_windows.told.words,
    d.raw.prepare(`SELECT time_commitment FROM orders WHERE id = ?`).get(d.ids.PATRICK).time_commitment], [200, '1:00 PM–3:00 PM', '1:00pm-2:30pm']);

  /* The rules in isolation. */
  eq('provenanceOf: ASKED / FORM / UNKNOWN / NONE', [
    provenanceOf({ time_commitment: '5:00pm-6:30pm' }, { firmness: 'HARD', window_text: '5:00pm-6:30pm' }, null),
    provenanceOf({ time_commitment: '8:00am-6:00pm' }, null, { text: '8am-6pm' }),
    provenanceOf({ time_commitment: '5:00pm-6:30pm' }, null, { text: '8am-6pm' }),
    provenanceOf({ time_commitment: null }, null, null)], ['ASKED', 'FORM', 'UNKNOWN', 'NONE']);
  eq('formWindowOf reads the first website row as it arrived', formWindowOf([{ source_type: 'MANUAL', raw_payload_json: '{"time_window":"9-5"}' },
    { source_type: 'WEBSITE', raw_payload_json: '{"time_window":"8:00am-6:00pm"}' }]).text, '8:00am-6:00pm');

  /* WIDE RANGES BY DEFAULT: the day-before range around a planned 2:45 PM. */
  const flex = promiseWindow({ plannedArrivalMin: 885, plannedDepartureMin: 950, commitmentText: null });
  ok('a customer with no hard time is told about two and a half hours (' + flex.minutes_wide + ' min)', flex.minutes_wide >= 145 && flex.minutes_wide <= 150 &&
    flex.start <= 885 && flex.end >= 885, flex);
  const four = promiseWindow({ plannedArrivalMin: 1000, plannedDepartureMin: 1065, commitmentText: 'after 4:00pm' });
  ok('  a hard "after 4" is told the customer’s own wide window, never narrower', four.start === 960 && four.minutes_wide >= 150, four);
}

console.log('\n== 3b. owner defaults: evening has a 4 PM floor; the website 8-6 is flexible, outside it is an ask ==');
{
  const e = parseCommitment('tomorrow evening'), w = parseCommitment('after work');
  eq('"tomorrow evening" / "after work": not before 4:00 PM (a hard floor), the evening preferred', [e.kind, e.earliestMinutes, e.floor,
    w.earliestMinutes, commitmentInterval('evening').start], ['AFTER', 960, true, 960, 960]);
  eq('  a time the customer said wins: "evening after 6" is after 6:00 PM', commitmentInterval('evening after 6').start, 1080);
  eq('  "morning" is still only a preference', commitmentInterval('morning'), null);
  eq('the website\u2019s all-day window is flexible; an appointment and a done-by are not', [isFlexibleDefaultWindow('8:00am-6:00pm'),
    isFlexibleDefaultWindow('10:00am-6:00pm'), isFlexibleDefaultWindow('8:00am-10:00am'), isFlexibleDefaultWindow('8am-6pm, not after 3pm'),
    isFlexibleDefaultWindow('anytime except 12-2')], [true, true, false, false, false]);
  eq('  approval only refuses a hard promise', [hardCommitmentText({ time_commitment: '8:00am-6:00pm' }), hardCommitmentText({ time_commitment: '1:00pm-2:30pm' })],
    [null, '1:00pm-2:30pm']);
  eq('  an Operator\u2019s HARD 8-6 stays hard for the planner', planningWindowsOf({ time_commitment: '8:00am-6:00pm',
    asked_window: { firmness: 'HARD', text: '8:00am-6:00pm' } }).hard, '8:00am-6:00pm');
  /* A driver free only 6:00 to 8:40 AM (hard) and one website order, 8-6: it used to be left out; now it is planned, as an ask. */
  const d = conradDay({ orders: [{ key: 'GWEN', name: 'Gwen Late', window: '8:00am-6:00pm', form: '8:00am-6:00pm' }] });
  d.raw.prepare(`UPDATE driver_availability SET requested_start = '06:00', estimated_end = '08:40', end_is_hard = 1 WHERE driver_id = 'd_conrad'`).run();
  const { plan } = await d.plan();
  const st = (plan.assignments[0] || { stops: [] }).stops[0] || {};
  ok('a driver free 6:00-8:40 AM: Gwen (8-6) is planned before 8:00 AM, not left out', st.order_id === d.ids.GWEN && st.planned_arrival_min < 480 &&
    !plan.unassigned.length, { st, un: plan.unassigned });
  ok('  never silently: plan.asks says "before their 8:00 AM\u20136:00 PM window. Ask them before the day is sent."',
    (plan.asks || []).some((q) => q.order_id === d.ids.GWEN && q.kind === 'EARLY_VS_FLEXIBLE' && /before their 8:00 AM\u20136:00 PM window\. Ask them/.test(q.says)), plan.asks);
  eq('  the stop says it too', st.outside_flexible && st.outside_flexible.kind, 'EARLY');
  ok('  and his hard 8:40 AM end, the drive back included, is kept', /^[78]:\d\d AM$/.test((plan.assignments[0] || {}).finishes || ''), plan.assignments[0]);
  const env = { HSF_DB: d.db, HSF_OPERATOR_TOKEN: ADMIN };
  const tw = (await call(orderGet, env, '/api/operator/orders/' + d.ids.GWEN, { params: { orderId: d.ids.GWEN } })).data.time_windows;
  eq('  the order sheet: asked 8-6 on her form (flexible), planned flexible, no question', [tw.asked.firmness, tw.hard_or_flexible,
    tw.planned_against.hard, tw.question], ['FLEXIBLE', 'FLEXIBLE', false, null]);
  ok('  in words', /all-day window: flexible/.test(tw.planned_against.provenance_words), tw.planned_against);
}

console.log('\n== 4. the driver’s "Ask to come early" ==');
{
  const d = conradDay();
  const TOKEN = 'tok_noidle_' + Math.random().toString(36).slice(2);
  ins(d.raw, 'driver_devices', { id: 'dev_conrad', driver_id: 'd_conrad', device_token_hash: sha(TOKEN), active: 1, created_at: TS });
  ins(d.raw, 'routes', { id: 'rte_idle', route_date: DATE, driver_id: 'd_conrad', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION',
    load_count: 1, approved_at: TS, created_at: TS, updated_at: TS,
    planned_schedule_json: JSON.stringify({ starts_at_barn: '12:30 PM', told_barn_at: '12:30 PM', finishes: '6:20 PM' }) });
  const snap = (name, extra = {}) => JSON.stringify({ name, address: '400 Invented Idle Way, Cumming, GA', items: [{ package: 'JUNIOR', quantity: 1 }],
    pkg: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500, payment_obligation: 'PAYMENT_DUE', ...extra });
  ins(d.raw, 'route_stops', { id: 'stp_pat', route_id: 'rte_idle', order_id: d.ids.PATRICK, stop_sequence: 1, status: 'PENDING', load_index: 1,
    planned_arrival_min: 815, planned_departure_min: 880, operational_snapshot_json: snap('Patrick Shape', { planned_wait_min: 0 }), version: 1, created_at: TS, updated_at: TS });
  ins(d.raw, 'route_stops', { id: 'stp_dan', route_id: 'rte_idle', order_id: d.ids.DAN, stop_sequence: 2, status: 'PENDING', load_index: 1,
    planned_arrival_min: 1020, planned_departure_min: 1085, operational_snapshot_json: snap('Dan Price', { planned_wait_min: 140, time_commitment: '5:00pm-6:30pm' }),
    version: 1, created_at: TS, updated_at: TS });
  ins(d.raw, 'customer_message_snapshots', { communication_id: 'com_dan4', order_id: d.ids.DAN, route_stop_id: 'stp_dan', route_id: 'rte_idle',
    route_version: 1, driver_id: 'd_conrad', driver_first_name: 'Conrad', delivery_date: DATE, range_start_min: 1020, range_end_min: 1110,
    planned_arrival_min: 1020, sent_at: TS, created_at: TS });
  const env = { HSF_DB: d.db, HSF_OPERATOR_TOKEN: ADMIN };
  const route = await call(routeGet, env, '/api/driver/route/current?view=full', { token: TOKEN });
  const st = ((route.data && route.data.stops) || []).find((s) => s.stop_id === 'stp_dan') || {};
  eq('the phone gets Dan’s told window, the planned wait, and no ask yet', [st.told_window, st.planned_wait_min, st.early_ask],
    [{ start_min: 1020, end_min: 1110, early_yes: false }, 140, null]);
  eq('  and his own hard window still travels as the promise', [st.promise_open_min, st.promise_close_min], [1020, 1110]);

  const ask = await call(onTimePost, env, '/api/driver/on-time', { token: TOKEN, body: { kind: 'EARLY_ASK', route_stop_id: 'stp_dan', proposed_min: 885 } });
  const again = await call(onTimePost, env, '/api/driver/on-time', { token: TOKEN, body: { kind: 'EARLY_ASK', route_stop_id: 'stp_dan', proposed_min: 885 } });
  eq('EARLY_ASK at 2:45 PM is recorded once (a replay is the same row)', [ask.status, ask.data.recorded, again.data.recorded,
    d.raw.prepare(`SELECT COUNT(*) AS n FROM early_arrival_asks WHERE kind = 'ASKED'`).get().n], [200, true, false, 1]);
  eq('  a time that is not a time is refused', (await call(onTimePost, env, '/api/driver/on-time', { token: TOKEN,
    body: { kind: 'EARLY_ASK', route_stop_id: 'stp_dan', proposed_min: 2000 } })).status, 400);
  eq('  another driver’s stop is not his', (await call(onTimePost, env, '/api/driver/on-time', { token: 'nobody',
    body: { kind: 'EARLY_ASK', route_stop_id: 'stp_dan', proposed_min: 885 } })).status >= 400, true);
  const yes = await call(onTimePost, env, '/api/driver/on-time', { token: TOKEN, body: { kind: 'EARLY_ANSWER', route_stop_id: 'stp_dan', answer: 'YES' } });
  eq('EARLY_ANSWER YES recorded', [yes.status, yes.data.recorded], [200, true]);
  const told = (await toldFor(d.db, [d.ids.DAN], DATE)).get(d.ids.DAN);
  eq('  a YES starts Dan’s told window at 2:45 PM for the planner (never a promise HSF made)', [told.start_min, told.end_min, told.early_yes], [885, 1110, true]);
  const route2 = await call(routeGet, env, '/api/driver/route/current?view=full', { token: TOKEN });
  const st2 = ((route2.data && route2.data.stops) || []).find((s) => s.stop_id === 'stp_dan') || {};
  eq('  the phone sees the ask and the yes', st2.early_ask, { asked_min: 885, answer: 'YES' });
  const hashA = await computeInputHash(d.db, DATE);
  ins(d.raw, 'customer_message_snapshots', { communication_id: 'com_dan5', order_id: d.ids.PATRICK, route_stop_id: 'stp_pat', route_id: 'rte_idle',
    route_version: 1, driver_id: 'd_conrad', driver_first_name: 'Conrad', delivery_date: DATE, range_start_min: 780, range_end_min: 930,
    planned_arrival_min: 815, sent_at: TS, created_at: TS });
  eq('a day-before text going out does NOT make a sent day look changed (not hashed)', await computeInputHash(d.db, DATE), hashA);

  /* The phone's own words (source pins: the app builds them offline). */
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the phone’s text: "Hi <Mr. X>, this is <driver> with High School Firewood. Is it okay if I come a little earlier, around <time>?"',
    app.includes("'Hi' + (greet ? ' ' + greet : '') + ', this is ' + rdDriverFirst() + ' with High School Firewood. ' +") &&
    app.includes("'Is it okay if I come a little earlier, around ' + earlyClockShort(at) + '?'"));
  ok('  no em dash in it', !/—/.test(app.slice(app.indexOf('function earlyAskText'), app.indexOf('function earlyAnswerOf'))));
  ok('  the button is "Ask to come early" and the answer is asked', app.includes("btn('Ask to come early', 'early-ask'") && app.includes("'Yes, come early', 'early-answer'"));
}

console.log('\n== 5. the read-only what-if ==');
{
  const d = conradDay({ withWarrick: false });
  /* Warrick is on file with a truck but has not said yes. */
  ins(d.raw, 'drivers', { id: 'd_warrick', display_name: 'Warrick Shape', active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
    role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(d.raw, 'trucks', { id: 't_d_warrick', driver_id: 'd_warrick', name: 'Truck', active: 1, capacity_evidence: 'ESTIMATED', capacity_juniors: 2,
    evidence_note: 'fixture (not measured)', make: 'Ford', model: 'F-150', created_at: TS, updated_at: TS });
  ins(d.raw, 'orders', { id: 'ord_idle_NEXT', canonical_key: 'kidle-next', customer_name: 'Hank Next', phone: '(555) 010-0148',
    address: '498 Invented Idle Way, Cumming, GA', package: 'SOPHOMORE', service: 'STACKED', order_status: 'ACKNOWLEDGED',
    requested_date: '2031-11-15', amount_due_cents: 10900, created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
  ins(d.raw, 'order_items', { id: 'oi_idle_next', order_id: 'ord_idle_NEXT', seq: 1, package: 'SOPHOMORE', quantity: 1, created_at: TS, updated_at: TS });
  const env = { HSF_DB: d.db, HSF_OPERATOR_TOKEN: ADMIN };
  const before = counts(d.raw);

  const early = await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { date: DATE,
    changes: [{ kind: 'DRIVER_HOURS', driver_id: 'd_conrad', start: '07:00' }] } });
  eq('"can Conrad start at 7:00?": answered, 200', [early.status, early.data.what_if, early.data.writes], [200, true, 'NONE']);
  eq('  the change, in words', early.data.changes.applied.map((c) => c.says), ['Conrad from 7:00 AM.']);
  ok('  new times per driver, a limit check for each, idle and the diff', early.data.drivers.length === 1 && early.data.limits.length === 1 &&
    early.data.idle && early.data.diff && early.data.against === 'CURRENT_PLAN', early.data);

  const will = await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { date: DATE,
    changes: [{ kind: 'ADD_DRIVER', driver_id: 'd_warrick', start: '12:00', end: '18:30' }, { kind: 'MOVE_STOP', order_id: d.ids.DAN, to_driver_id: 'd_warrick' }] } });
  const wDan = will.data.drivers.find((x) => x.driver_id === 'd_warrick');
  ok('"if Warrick came and took Dan": Warrick carries Dan', wDan && wDan.stops.some((s) => s.order_id === d.ids.DAN), will.data.drivers);
  ok('  the diff says Dan moved from Conrad to Warrick', will.data.diff.moved.some((m) => m.order_id === d.ids.DAN && /Conrad/.test(m.from) && /Warrick/.test(m.to)), will.data.diff);

  const hard = await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { date: DATE,
    changes: [{ kind: 'DRIVER_HOURS', driver_id: 'd_conrad', end: '15:00', end_is_hard: true }] } });
  const lim = hard.data.limits[0] || {};
  ok('"if Conrad must be done by 3:00": never planned past it, the drive back included', lim.end_is_hard && lim.ok && lim.finishes_min <= 900 &&
    /inside the 3:00 PM he has to finish by/.test(lim.says), lim);
  ok('  Dan (5:00-6:30) is left out, with why', hard.data.unassigned.some((u) => u.order_id === d.ids.DAN && u.why_not_placed), hard.data.unassigned);
  ok('  and the summary says so', /Dan Price is left out/.test(hard.data.says), hard.data.says);

  const add = await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { date: DATE,
    changes: [{ kind: 'ADD_ORDER', order_id: 'ord_idle_NEXT' }] } });
  ok('"could Hank (next week) go today?": planned on this day, said as added', add.data.diff.added.some((x) => x.order_id === 'ord_idle_NEXT') ||
    add.data.unassigned.some((u) => u.order_id === 'ord_idle_NEXT'), add.data.diff);

  const refused = await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { date: DATE,
    changes: [{ kind: 'DRIVER_HOURS', driver_id: 'd_warrick', start: '07:00' }, { kind: 'MOVE_STOP', order_id: d.ids.DAN, to_driver_id: 'd_warrick' },
      { kind: 'DRIVER_HOURS', driver_id: 'd_conrad', start: '7am' }, { kind: 'NOPE' }] } });
  eq('changes that cannot apply are refused in words', refused.data.changes.refused.map((c) => c.says), [
    'Warrick is not driving this day. Ask with ADD_DRIVER.', 'Warrick is not driving this day.', 'start must be HH:MM, like 07:00.',
    'kind is one of DRIVER_HOURS, ADD_DRIVER, REMOVE_DRIVER, MOVE_STOP, ADD_ORDER, REMOVE_ORDER']);
  eq('  a date is required', (await call(whatIfPost, env, '/api/operator/plan/what-if', { body: { changes: [] } })).status, 400);

  eq('NOTHING WAS WRITTEN: every table has the rows it had', counts(d.raw), before);

  /* Against the APPROVED day. */
  ins(d.raw, 'routes', { id: 'rte_wi', route_date: DATE, driver_id: 'd_conrad', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION',
    load_count: 1, approved_at: TS, created_at: TS, updated_at: TS,
    planned_schedule_json: JSON.stringify({ starts_at_barn: '12:30 PM', finishes: '6:20 PM', paid_minutes: 350 }) });
  ins(d.raw, 'route_stops', { id: 'stp_wi1', route_id: 'rte_wi', order_id: d.ids.PATRICK, stop_sequence: 1, status: 'PENDING', load_index: 1,
    planned_arrival_min: 815, planned_departure_min: 880, version: 1, created_at: TS, updated_at: TS });
  ins(d.raw, 'route_stops', { id: 'stp_wi2', route_id: 'rte_wi', order_id: d.ids.DAN, stop_sequence: 2, status: 'PENDING', load_index: 1,
    planned_arrival_min: 1020, planned_departure_min: 1085, version: 1, created_at: TS, updated_at: TS });
  const sent = counts(d.raw);
  const r = await whatIf(d.db, env, DATE, [{ kind: 'DRIVER_HOURS', driver_id: 'd_conrad', start: '07:00' }]);
  eq('a sent day is compared against what was approved', r.against, 'APPROVED');
  ok('  each change of time is listed with before and after', Array.isArray(r.diff.time_changes) && r.diff.time_changes.every((t) => t.before && t.after), r.diff);
  eq('  and still nothing is written', counts(d.raw), sent);
  const ro = readOnlyDb(d.db);
  await ro.prepare(`INSERT INTO order_time_windows (id, order_id, kind, source, recorded_at, created_at) VALUES ('x','y','TOLD','CALL','a','b')`).run();
  eq('readOnlyDb swallows a write and counts it', [ro.blocked.length, d.raw.prepare(`SELECT COUNT(*) AS n FROM order_time_windows`).get().n], [1, 0]);
}

console.log('\n== 6. a pin the planner cannot keep says why ==');
{
  const d = conradDay({ withWarrick: true });
  d.raw.prepare(`UPDATE driver_availability SET estimated_end = '15:00', end_is_hard = 1 WHERE driver_id = 'd_warrick'`).run();
  const inputs = await loadInputs(d.db, DATE);
  const build = (extra) => buildOptInput({ orders: inputs.orders, drivers: inputs.planDrivers, trucks: inputs.trucks,
    availability: inputs.availability, standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(), matrix: matrix(), ...(extra || {}) });
  const r = planWithPins({ build, recommend: (inp) => recommendPlan(inp, {}),
    pins: [{ order_id: d.ids.DAN, kind: 'DRIVER', target_driver_id: 'd_warrick', created_by: 'test' }] });
  eq('Dan pinned to Warrick, who must be done by 3:00: refused', [r.pinned, !!r.refused], [false, true]);
  ok('  with the physical reason, in words: Warrick’s day would run past the 3:00 PM he said, the drive back counted',
    r.refused && /^Dan Price cannot go with Warrick: Warrick’s day would run to about \d+:\d\d PM, past the 3:00 PM he said he has to finish by \(the drive back counts\)\.$/
      .test(r.refused.says) && r.refused.not_kept && r.refused.not_kept.because === 'DRIVER_END', r.refused);
  ok('  never the old blame on another customer ("miss Patrick Shape’s promised time")', !/Patrick/.test(r.refused.says), r.refused.says);
  ok('  the day is HSF’s own plan, with Dan served', dan(r.plan) && dan(r.plan).a.driver_id === 'd_conrad', r.plan.assignments);
  /* NOT_KEPT itself (a pinned day that left him off Warrick's route): the same reader and the same sentence. */
  const plain = recommendPlan(build({}), {});
  const why = whyPinNotKept(plain._input, plain._solution, d.ids.DAN, 'd_warrick');
  eq('whyPinNotKept on a day without Dan on Warrick: DRIVER_END', why && why.code, 'DRIVER_END');
  const words = planWithPinsWords({ why: 'NOT_PLACED' }, why, { customer: 'Dan Price', driver: 'Warrick' });
  ok('  NOT_KEPT says it the same way', /^Dan Price cannot go with Warrick: Warrick’s day would run to about/.test(words), words);
  eq('  a driver who is not driving keeps its own sentence', planWithPinsWords({ why: 'DRIVER_NOT_ON_DAY' }),
    'That driver is not driving this day, so the change cannot be kept.');
}

console.log('\n== 7. the release markers ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('Operator 5.0H.180.0', /OPERATOR_BUILD = 'Operator 5\.0H\.180\.0'/.test(op));
  ok('Driver 4.43.0 / hsf-driver-v120', /var APP_BUILD = 'Driver build 4\.43\.0'/.test(readFileSync(join(ROOT, 'app.js'), 'utf8')) &&
    /self\.HSF_CACHE = 'hsf-driver-v120'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')) &&
    /Driver build 4\.43\.0 \/ hsf-driver-v120/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')));
  ok('migration 0120 (no-idle-1, renumbered from 0119) is additive (no UPDATE / DROP / ALTER)', !/^\s*(UPDATE|DROP|ALTER)\b/mi.test(readFileSync(join(ROOT, 'migrations/0120_order_time_windows.sql'), 'utf8')));
  const planJs = readFileSync(join(ROOT, 'functions/api/operator/plan.js'), 'utf8');
  ok('the approval artifact carries each stop’s planned wait, and approval freezes it into the snapshot',
    /planned_wait_min: st\.planned_wait_min === undefined \? null : st\.planned_wait_min/.test(planJs) &&
    /snapshot\.planned_wait_min = /.test(readFileSync(join(ROOT, 'functions/_lib/day-commit.mjs'), 'utf8')));
  ok('the Operator says every wait before the day is sent', /data-idle-gap=/.test(op) && /idle\.gaps\.forEach/.test(op));
  ok('the order sheet shows both windows and records what they asked', /Customer asked for/.test(op) && /HSF told them/.test(op) &&
    /Planned against/.test(op) && /RECORD WHAT THEY ASKED FOR/.test(op));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
