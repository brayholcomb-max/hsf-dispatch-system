/* ST1 — THE STAFFING ANSWER IS TRUE (OS1 B2/B3, test matrix D2 + H3 pure half).
 *
 * Pure: `decide()` and `staffingWords()` only, no database, no solve.
 *
 *   1. "More drivers" is the ADDED drivers the plan actually uses, never `drivers_used − confirmed`.
 *      The field headline of 2026-09-25 (FIND 0 MORE DRIVERS on a day that needed one) is reproduced
 *      and can no longer be produced by any option set.
 *   2. A confirmed driver is NEVER silently replaced (owner rule 2026-09-27), even by a cheaper plan.
 *      He is kept whenever keeping him is feasible (KEEP_ADD). When keeping him is infeasible, or costs
 *      more than the 7% ceiling over releasing him, the answer SURFACES a keep-or-release decision
 *      ("Conrad instead of Lowell … Keep or release?"); the 7% never authorises anything by itself.
 *
 *   node tests/backend/staffing-truth.test.mjs
 */
import { decide, staffingWords, optionShape } from '../../functions/_lib/staffing-decision.mjs';
import { PREMIUM_CEILING } from '../../functions/_lib/staffing-tightness.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const S = (used, cents, feasible = true, deferred = feasible ? 0 : 1) => ({ drivers_used: used, labor_cents: cents, feasible, deferred, violations: 0 });
/* A summary the way the engine builds it: one work_by_driver key per driver with stops. */
const W = (ids, cents, feasible = true) => ({ ...S(ids.length, cents, feasible), work_by_driver: Object.fromEntries(ids.map((id) => [id, { deliveries: 1 }])) });
const words = (d) => staffingWords(d);
const text = (w) => (w.headline || '') + ' ' + (w.detail || '');

console.log('\n== the field repro: a swap used to read FIND 0 MORE DRIVERS ==');
{
  /* The audit's exact call, no work_by_driver. */
  const d = decide({ confirmed: 1, base: S(1, 20000, false, 2), options: [{ added: ['c'], summary: S(1, 21000) }] });
  ok('REQUIRED is never 0 more', !(d.state === 'REQUIRED' && d.required_more === 0), d);
  eq('it is 1 driver, and only as a decision about the confirmed one', [d.state, d.required_more, d.mode], ['REQUIRED', 1, 'KEEP_OR_RELEASE']);
  const w = words(d);
  ok('  the headline never says FIND 0', !/FIND 0\b/.test(w.headline), w);
  ok('  it says it is instead of someone, and asks keep or release', /instead of/i.test(text(w)) && /Keep or release\?/.test(text(w)), w);

  /* The engine's own shape, with names. */
  const d2 = decide({ confirmed: 1, confirmed_ids: ['lowell'], names: { lowell: 'Lowell Pike', conrad: 'Conrad Vale' },
    base: W(['lowell'], 20000, false), options: [{ added: ['conrad'], summary: W(['conrad'], 26000) }] });
  eq('with names: a decision, 1', [d2.state, d2.required_more, d2.mode, d2.adds, d2.replaces], ['REQUIRED', 1, 'KEEP_OR_RELEASE', ['conrad'], ['lowell']]);
  const w2 = words(d2);
  eq('  headline', w2.headline, 'DECIDE: KEEP LOWELL?');
  ok('  "Conrad instead of Lowell"', /Conrad instead of Lowell would keep every promise/.test(w2.detail), w2);
  ok('  and Lowell stays unless somebody decides', /Keep or release\? He stays unless you decide\./.test(w2.detail), w2);
}

console.log('\n== an added driver the plan leaves home is not "more" ==');
{
  const d = decide({ confirmed: 1, confirmed_ids: ['a'], base: W(['a'], 20000), options: [{ added: ['x'], summary: W(['a'], 19000) }] });
  eq('base feasible, x unused: ENOUGH', [d.state, d.required_more, d.optimal_more], ['ENOUGH', 0, 0]);
  const p = decide({ confirmed: 1, confirmed_ids: ['a'], base: W(['a'], 20000, false),
    options: [{ added: ['x', 'y'], summary: W(['a', 'y'], 30000) }] });
  eq('a pair where only y works: 1 more, and it is y', [p.state, p.required_more, p.adds], ['REQUIRED', 1, ['y']]);
}

console.log('\n== the base search missed: a plan using nobody added keeps every promise ==');
{
  const d = decide({ confirmed: 2, confirmed_ids: ['a', 'b'], base: W(['a', 'b'], 30000, false),
    options: [{ added: ['x'], summary: W(['a', 'b'], 29000) }] });
  eq('ENOUGH, flagged', [d.state, d.required_more, d.base_search_miss], ['ENOUGH', 0, true]);
  eq('  and the words are STAFFING READY', words(d).headline, 'STAFFING READY');
}

console.log('\n== KEEP vs REPLACE: the ' + Math.round(PREMIUM_CEILING * 100) + '% ceiling ==');
{
  const names = { lowell: 'Lowell Pike', conrad: 'Conrad Vale' };
  const mk = (keepCents, accepted = []) => decide({ confirmed: 1, confirmed_ids: ['lowell'], accepted_ids: accepted, names,
    base: W(['lowell'], 20000, false),
    options: [{ added: ['conrad'], summary: W(['conrad'], 30000) },
              { added: ['conrad'], keep_for: 'conrad', summary: W(['lowell', 'conrad'], keepCents) }] });
  const k5 = mk(31500);                         // +5%
  eq('KEEP_ADD at +5% is chosen, no question', [k5.state, k5.required_more, k5.mode, k5.decision_needed], ['REQUIRED', 1, 'KEEP_ADD', null]);
  eq('  the comparison is recorded', [k5.keep_replace[0].chosen, k5.keep_replace[0].why, k5.keep_replace[0].premium_pct], ['KEEP', 'WITHIN_CEILING', 5]);
  ok('  "FIND 1 MORE DRIVER" and Lowell keeps his shift', words(k5).headline === 'FIND 1 MORE DRIVER' && /Lowell keeps a confirmed shift/.test(words(k5).detail), words(k5));
  const k7 = mk(32100);                         // exactly +7%: inside the ceiling
  eq('exactly +7% keeps him, no question', [k7.mode, k7.decision_needed], ['KEEP_ADD', null]);
  const k9 = mk(32700);                         // +9%
  eq('KEEP_ADD at +9%: he is STILL kept, and a person is asked', [k9.state, k9.mode, k9.decision_needed && k9.decision_needed.why], ['REQUIRED', 'KEEP_ADD', 'KEEP_COSTS_MORE']);
  ok('  "Keeping Lowell costs $27.00 more (9%) than Conrad instead. Keep or release?"',
    /Keeping Lowell costs \$27\.00 more \(9%\) than Conrad instead\. Keep or release\? He stays unless you decide\./.test(words(k9).detail), words(k9));
  const acc = mk(40000, ['lowell']);             // +33%, and Lowell accepted an offer
  eq('an ACCEPTED shift is kept whatever the saving (and the owner is told what it costs)', [acc.mode, acc.keep_replace[0].why, acc.decision_needed.accepted], ['KEEP_ADD', 'KEEP_COSTS_MORE', ['lowell']]);
  const accInf = decide({ confirmed: 1, confirmed_ids: ['lowell'], accepted_ids: ['lowell'], names,
    base: W(['lowell'], 20000, false),
    options: [{ added: ['conrad'], summary: W(['conrad'], 30000) },
              { added: ['conrad'], keep_for: 'conrad', summary: W(['lowell', 'conrad'], 31000, false) }] });
  eq('keeping him is not feasible: a keep-or-release decision, never a replacement', [accInf.mode, accInf.decision_needed.why], ['KEEP_OR_RELEASE', 'KEEP_NOT_FEASIBLE']);
  ok('  and the words say why', /Keeping Lowell is not feasible: no plan with him keeps every promise\. Keep or release\?/.test(words(accInf).detail), words(accInf));
}

console.log('\n== H3: a cheaper swap on a staffed day is a QUESTION, never a replacement ==');
{
  const d = decide({ confirmed: 1, confirmed_ids: ['a'], names: { a: 'Arlo Quill', b: 'Birchley Stone' },
    base: W(['a'], 30000), options: [{ added: ['b'], summary: W(['b'], 20000) }] });
  eq('Arlo stays: ENOUGH, with a keep-or-release question', [d.state, d.mode, d.decision_needed && d.decision_needed.why], ['ENOUGH', null, 'KEEP_COSTS_MORE']);
  const w = words(d);
  ok('  "Keeping Arlo costs $100.00 more (50%) than Birchley instead. Keep or release?"',
    /Keeping Arlo costs \$100\.00 more \(50%\) than Birchley instead\. Keep or release\?/.test(w.detail), w);
  ok('  never "0 MORE"', !/\b0 MORE/.test(w.headline), w);
  const small = decide({ confirmed: 1, confirmed_ids: ['a'], base: W(['a'], 21000), options: [{ added: ['b'], summary: W(['b'], 20000) }] });
  eq('  a swap saving under the ceiling asks nothing at all', [small.state, small.decision_needed], ['ENOUGH', null]);
}

console.log('\n== exhaustive grid: never FIND 0, and "more" = added drivers the plan uses ==');
{
  let cases = 0, bad = [];
  const subsets = (xs) => xs.reduce((acc, x) => acc.concat(acc.map((s) => s.concat([x]))), [[]]);
  for (let nc = 0; nc <= 3; nc++) {
    const conf = ['c1', 'c2', 'c3'].slice(0, nc);
    for (let na = 0; na <= 2; na++) {
      const add = ['x1', 'x2'].slice(0, na);
      for (const baseFeasible of [true, false]) {
        for (const baseUsed of subsets(conf)) {
          for (const usedC of subsets(conf)) {
            for (const usedA of subsets(add)) {
              for (const feasible of [true, false]) {
                for (const shape of ['WORK', 'COUNT']) {
                  cases++;
                  const used = usedC.concat(usedA);
                  const summary = shape === 'WORK' ? W(used, 10000 + 1000 * used.length + 7 * usedA.length, feasible)
                    : S(used.length, 10000 + 1000 * used.length, feasible);
                  const base = shape === 'WORK' ? W(baseUsed, 12000, baseFeasible) : S(baseUsed.length, 12000, baseFeasible);
                  const d = decide({ confirmed: nc, confirmed_ids: shape === 'WORK' ? conf : null, base,
                    options: na ? [{ added: add, summary }] : [] });
                  const w = words(d);
                  const problems = [];
                  if (d.state === 'REQUIRED' && d.required_more === 0) problems.push('REQUIRED/0');
                  if (/FIND 0\b/.test(w.headline || '') || /\b0 MORE/.test(w.headline || '')) problems.push('FIND 0 words');
                  if (d.state === 'SUGGESTED' && !(d.optimal_more >= 1)) problems.push('SUGGESTED/0');
                  if (d.state === 'REQUIRED' && d.required_more > 0 && d.adds.length !== d.required_more) problems.push('adds≠required_more');
                  if (shape === 'WORK' && d.state === 'REQUIRED' && d.required_more > 0 &&
                      JSON.stringify(d.adds) !== JSON.stringify(usedA)) problems.push('adds are not the used added drivers');
                  if (d.mode === 'REPLACE') problems.push('a confirmed driver replaced');
                  if (d.mode === 'KEEP_OR_RELEASE' && !(/instead of/i.test(text(w)) && /Keep or release\?/.test(text(w)))) problems.push('decision not worded');
                  if (d.mode === 'KEEP_OR_RELEASE' && /FIND \d+ MORE/.test(w.headline)) problems.push('swap called "more"');
                  if (problems.length) bad.push({ nc, na, baseFeasible, baseUsed, usedC, usedA, feasible, shape, problems, d: { state: d.state, required_more: d.required_more, mode: d.mode, adds: d.adds }, w });
                }
              }
            }
          }
        }
      }
    }
  }
  ok('grid: ' + cases + ' cases, no FIND 0, no REQUIRED/0, "more" = used added, nobody replaced, decisions worded', bad.length === 0, bad.slice(0, 3));
}

console.log('\n== 1000 random option sets ==');
{
  let seed = 20260927;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = (xs) => xs.filter(() => rnd() < 0.5);
  let bad = [];
  for (let i = 0; i < 1000; i++) {
    const conf = ['c1', 'c2', 'c3'].slice(0, Math.floor(rnd() * 4));
    const pool = ['x1', 'x2', 'x3', 'x4'];
    const baseF = rnd() < 0.4;
    const base = W(pick(conf), 10000 + Math.floor(rnd() * 20000), baseF);
    const opts = [];
    const n = Math.floor(rnd() * 5);
    for (let k = 0; k < n; k++) {
      const add = pick(pool).slice(0, 2);
      if (!add.length) continue;
      const o = { added: add, summary: W(pick(conf).concat(pick(add)), 10000 + Math.floor(rnd() * 20000), rnd() < 0.6) };
      opts.push(o);
      if (rnd() < 0.3) opts.push({ added: add, keep_for: add.slice().sort().join('+'), summary: W(conf.concat(pick(add)), 10000 + Math.floor(rnd() * 25000), rnd() < 0.6) });
    }
    const d = decide({ confirmed: conf.length, confirmed_ids: conf, accepted_ids: conf.filter(() => rnd() < 0.3), base, options: opts });
    const w = words(d);
    if ((d.state === 'REQUIRED' && d.required_more === 0) || /FIND 0\b|\b0 MORE/.test(w.headline || '') ||
        d.mode === 'REPLACE' || (d.mode === 'KEEP_OR_RELEASE' && !/Keep or release\?/.test(text(w))) ||
        (d.decision_needed && !/Keep or release\?/.test(text(w)))) bad.push({ i, d: { state: d.state, required_more: d.required_more, mode: d.mode }, w });
  }
  ok('1000 random option sets: never REQUIRED/0, never FIND 0, nobody replaced, every decision asked', bad.length === 0, bad.slice(0, 3));
}

console.log('\n== words are a pure function of the stored answer ==');
{
  const d = decide({ confirmed: 1, confirmed_ids: ['lowell'], names: { lowell: 'Lowell Pike', conrad: 'Conrad Vale' },
    base: W(['lowell'], 20000, false), options: [{ added: ['conrad'], summary: W(['conrad'], 26000) }] });
  /* What storeAnswer keeps: JSON, no functions, no option objects. */
  const stored = JSON.parse(JSON.stringify({ state: d.state, confirmed: d.confirmed, required_more: d.required_more,
    optimal_more: d.optimal_more, mode: d.mode, swap: d.swap, kept: d.kept, tried_up_to: d.tried_up_to,
    decision_needed: d.decision_needed }));
  eq('same words from the stored fields', staffingWords(stored), staffingWords(d));
  eq('optionShape reads the plan, not the count', optionShape({ added: ['x'], summary: W(['x'], 1) }, { confirmedIds: ['a'] }).mode, 'REPLACE');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
