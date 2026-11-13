/* PASS 5.0H.39 — one missing fact must not hold up a business.
 *
 * Lowell Hargrove has a 2022 Frontier SV and nobody has said whether it has the
 * five-foot bed or the six. That is genuinely unknown, and the whole audit
 * question is whether one unknown truck is a nuisance or a blocker.
 *
 * It has to fail CLOSED and QUIET:
 *
 *   closed  the planner may never guess his capacity, and must never treat
 *           "unknown" as "holds nothing" — the second is a number, and numbers
 *           get used in arithmetic
 *   quiet   Harlan must not see a warning about Lowell every morning when Lowell
 *           is not working. A permanent warning is a warning nobody reads
 *   ready   and the day his bed length arrives, typing it in must activate him
 *           on the spot — no script, no migration, no developer
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/lowell-fails-closed.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { capacityOf, capacityDetail, readiness } from '../../functions/_lib/trucks.mjs';
import { modelFromMeasuredBed } from '../../functions/_lib/capacity-model.mjs';
import { readFileSync } from 'node:fs';
import { CAPACITY_MODEL_REV } from '../../functions/_lib/capacity-model.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

/* ============================================ 1. UNKNOWN IS NOT ZERO */
console.log('\n== unknown is not a number ==');
const lowell = { capacity_evidence: 'UNKNOWN', capacity_juniors: 0,
                year: '2022', make: 'Nissan', model: 'Frontier', trim: 'SV 4x4',
                model_capacity_je: null, model_planning_je: null };
eq('his capacity is null, not a value', capacityOf(lowell), null);
ok('and specifically not zero', capacityOf(lowell) !== 0);
eq('the basis says UNKNOWN', capacityDetail(lowell).basis, 'UNKNOWN');
const r = readiness(lowell);
eq('he is not ready to be planned', r.ready, false);
ok('and the screen is told why in words', /UNKNOWN|not been established|unknown/i.test(r.what + ' ' + r.why), r);

/* Knowing the truck does not mean knowing the bed. */
eq('naming the truck does not manufacture a capacity',
   capacityOf({ ...lowell, bed_description: null, truck_size: 'HALF_TON' }), null);
eq('and neither does a trim level', capacityOf({ ...lowell, trim: 'SV 4x4' }), null);

/* ================================ 2. THE PLANNER CANNOT USE HIM BY ACCIDENT */
console.log('\n== the planner cannot guess ==');
const adapterSrc = readFileSync(
  new URL('../../functions/_lib/optimizer/adapter.mjs', import.meta.url), 'utf8');
/* OS1: the one authority is now approval's answer, planningCapacityOf (Stage K0 port), which is
   capacityOf gated by readiness. Either name is the authority; a default is never substituted. */
ok('the adapter reads capacity through the one authority',
   /(capacityOf|planningCapacityOf)\(truck\)/.test(adapterSrc));
ok('and never substitutes a default when it gets nothing back',
   !/(capacityOf|planningCapacityOf)\([^)]*\)\s*\|\|\s*\d/.test(adapterSrc));

const commitSrc = readFileSync(
  new URL('../../functions/_lib/day-commit.mjs', import.meta.url), 'utf8');
ok('the day commit also goes through capacityOf', /capacityOf\(/.test(commitSrc));
ok('and never falls back to a number', !/capacityOf\([^)]*\)\s*\|\|\s*\d/.test(commitSrc));

/* ======================================= 3. QUIET WHEN HE IS NOT WORKING */
console.log('\n== quiet when he is not working ==');
const boardSrc = readFileSync(
  new URL('../../functions/api/operator/assignment-board.js', import.meta.url), 'utf8');
ok('capacity blockers are raised only for drivers actually carrying customers',
   /const carrying = driverRows\.filter\(\(d\) => d\.assigned_stops > 0\)/.test(boardSrc));
ok('and the reason is written down',
   /A driver with no truck who is carrying nothing is not blocking anybody/.test(boardSrc));
ok('the capacity list itself iterates only over those carrying',
   /const needsCapacity = \[\];\s*\n\s*for \(const d of carrying\)/.test(boardSrc));

const health = await api('/api/health');
if (health.status === 200) {
  const today = await api('/api/operator/today');
  const needs = (today.data && today.data.needs_you) || [];
  /* A soft driver ask ("Check who could drive: ..., Lowell") on some booked Saturday is Lyle's
     outreach naming the roster, not a warning about Lowell's truck (round 32 provenance: an earlier
     suite's fixture day). Such an ask must still never talk about his truck; every other card
     naming him is the noise this section forbids. */
  /* promise-arrival-1: "Ask <driver> what time he can be at the barn" (DRIVER_START_ASSUMED) is Bray's ask about a YES
     with no start time, raised for an earlier suite's fixture route on business today or tomorrow (a Friday or
     Saturday gate). It is an ask too, and it never talks about his truck either. */
  const isAsk = (x) => x.type === 'OBLIGATION_DRIVER_OUTREACH' || x.type === 'OBLIGATION_DRIVER_START_ASSUMED';
  const asks = needs.filter((x) => isAsk(x) && /lowell/i.test(String(x.title || '')));
  ok('an ask naming Lowell never mentions his truck or capacity',
     asks.every((x) => !/frontier|truck|capacity|bed/i.test(String(x.title || '') + String(x.detail || ''))),
     asks.map((x) => ({ type: x.type, title: x.title })));
  const aboutLowell = needs.filter((x) => !isAsk(x) &&
    /lowell|frontier/i.test(String(x.title || '') + String(x.detail || '')));
  /* The card itself goes in the failure, so a state-dependent hit names what raised it. */
  ok('TODAY says nothing about Lowell while he is not working  got=' + aboutLowell.length,
     aboutLowell.length === 0,
     aboutLowell.map((x) => ({ type: x.type, title: x.title, for_date: x.for_date || null })));

  /* ================== 4. ONE FACT ACTIVATES HIM, WITH NO CODE CHANGE */
  console.log('\n== one fact in, and he is working ==');
  const stamp = 4471 * 100000 + (Date.now() % 100000);
  const mk = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Bedless ' + stamp, phone: '(555) 447-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const id = mk.data && mk.data.driver_id;
  ok('a driver with an unmeasured truck can exist', !!id);

  if (id) {
    const base = { driver_id: id, truck_type: 'PICKUP', stacking_method: 'STACKED',
                   year: '2022', make: 'Nissan', model: 'Frontier', trim: 'SV 4x4',
                   capacity_evidence: 'UNKNOWN' };
    await api('/api/operator/trucks', { body: base });
    const before = await api('/api/operator/export?entity=trucks&format=json');
    const rowsBefore = ((before.data && (before.data.rows || before.data.results)) || [])
      .filter((t) => t.driver_id === id);
    ok('the truck is on file', rowsBefore.length === 1, { n: rowsBefore.length });
    if (rowsBefore.length) {
      eq('with no capacity at all', rowsBefore[0].capacity_evidence, 'UNKNOWN');
      eq('and no planning number', rowsBefore[0].model_planning_je, null);
      eq('and it cannot be planned', capacityOf(rowsBefore[0]), null);
    }

    /* The one fact. Typed into the app, by a person, on a phone. */
    await api('/api/operator/trucks', { body: {
      ...base, bed_length_in: 59.5, bed_width_in: 61.4, side_height_in: 18.6 } });
    const after = await api('/api/operator/export?entity=trucks&format=json');
    const rowsAfter = ((after.data && (after.data.rows || after.data.results)) || [])
      .filter((t) => t.driver_id === id);

    ok('the truck is still one row — no duplicate was created', rowsAfter.length === 1,
       { n: rowsAfter.length });
    if (rowsAfter.length) {
      const t = rowsAfter[0];
      eq('the bed alone produced a MODEL estimate', t.capacity_evidence, 'MODEL_ESTIMATE');
      ok('with a planning capacity', Number(t.model_planning_je) > 0, t.model_planning_je);
      /* THE CURRENT REVISION, READ FROM THE MODEL. Hardcoding 2 meant this
         assertion failed the moment the model was corrected — it was pinning
         history rather than guarding the invariant, which is that a stored
         capacity records WHICH revision computed it. */
      ok('computed under the current model revision',
         Number(t.capacity_model_rev) === CAPACITY_MODEL_REV,
         t.capacity_model_rev);
      ok('and he is now plannable', capacityOf(t) > 0, capacityOf(t));
      ok('the rail-level volume is kept beside it',
         Number(t.rail_level_box_cuft) > 0, t.rail_level_box_cuft);
      ok('and the operational envelope is the larger of the two',
         Number(t.hsf_envelope_cuft) > Number(t.rail_level_box_cuft), t);
      ok('it still calls itself a model, not a measurement',
         /MODEL ESTIMATE/.test(String(t.evidence_note || '')), t.evidence_note);
      ok('and still refuses to talk about weight',
         /weight|safety rating/i.test(String(t.evidence_note || '')));
    }
  }
} else {
  console.log('   (no dev server — the live half of this suite needs one)');
  failures++;
  console.log('FAIL the live half of this suite could not run');
}

/* ============================ 5. A HUMAN STILL OUTRANKS THE ARITHMETIC */
console.log('\n== measuring a bed never overrules a person ==');
const measured = modelFromMeasuredBed({ bed_length_in: 59.5, bed_width_in: 61.4, side_height_in: 18.6 });
ok('a measured bed produces a model', !!measured && measured.hsf_planning_je > 0);
const trucksSrc = readFileSync(new URL('../../functions/_lib/trucks.mjs', import.meta.url), 'utf8');
ok('the model is only computed when nobody has said better',
   /evidence === 'UNKNOWN' \|\| evidence === 'MODEL_ESTIMATE'/.test(trucksSrc));
ok('and the reason is written down beside it',
   /the model only fills a vacuum/i.test(trucksSrc));
const owner = { capacity_evidence: 'ESTIMATED', capacity_juniors: 2,
                model_planning_je: 1.7 };
eq('an owner estimate still wins', capacityOf(owner), 2);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
