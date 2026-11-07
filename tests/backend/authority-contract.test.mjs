/* Pass 5.0H.8 — the field contract, compared MECHANICALLY.

   expected_home was read by the optimizer for three passes while the hash and
   triggers never watched it, and no test could notice because the three lists
   lived in three files as prose. This suite parses the actual artifacts:

     * the ORDER columns computeInputHash() selects,
     * the ORDER fields migration 0018's UPDATE trigger watches,
     * the ORDER fields buildOptInput() actually reads,

   and fails when any list drifts from the others. It also pins the effective-
   date expression to being IDENTICAL everywhere it appears.

     node tests/backend/authority-contract.test.mjs   (no server needed) */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (label, cond, extra) => {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
};
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const dayCommit = readFileSync(join(root, 'functions/_lib/day-commit.mjs'), 'utf8');
const migration = readFileSync(join(root, 'migrations/0018_selected_date_orders_and_items.sql'), 'utf8');
const adapter = readFileSync(join(root, 'functions/_lib/optimizer/adapter.mjs'), 'utf8');

/* ---- 1. the hash's selected order columns ---- */
const hashSelect = (dayCommit.match(/SELECT o\.id,([\s\S]*?)FROM orders o/) || [])[1] || '';
const hashCols = [...hashSelect.matchAll(/o\.([a-z_]+)/g)].map((m) => m[1]).sort();
console.log('hash columns:', hashCols.join(', '));

/* ---- 2. the trigger's watched fields ---- */
const trgBlock = (migration.match(/trg_pa_orders_upd AFTER UPDATE ON orders([\s\S]*?)BEGIN/) || [])[1] || '';
const trgFields = [...new Set([...trgBlock.matchAll(/OLD\.([a-z_]+)/g)].map((m) => m[1]))]
  .filter((f) => !['data_mode'].includes(f)).sort();
console.log('trigger fields:', trgFields.join(', '));

/* ---- 3. what the optimizer input actually reads per order ---- */
/* THE WHOLE per-order MAPPING, delimited by what it is rather than by how long
   it happens to be.

   This used to try `orders.map((o)` — which has never matched, because the real
   code is `orders.map((o, i) =>` — and then fall back to a fixed 3,000-
   character window from `buildOptInput`. That fallback made the test a function
   of FILE LENGTH: adding a comment inside buildOptInput pushed `expected_home`
   out of the window and failed an assertion about authority coverage, which is
   exactly the kind of false alarm that teaches people to ignore a suite.

   Now it runs from the start of the mapping to the line that closes it, so it
   grows with the code it is reading. */
/* `let` since order-split-trips-1: an order bigger than every truck is replaced by its trips right
   after this mapping (same fields, read again from the same order). */
const optStart = adapter.search(/(?:const|let) stops = orders\.map\(/);
const optEnd = adapter.indexOf('\n  });', optStart);
const optBlock = optStart >= 0 && optEnd > optStart
  ? adapter.slice(optStart, optEnd)
  : '';
const optFields = [...new Set([...optBlock.matchAll(/o\.([a-z_]+)/g)].map((m) => m[1]))].sort();
console.log('optimizer reads:', optFields.join(', '));

/* The contract: every optimizer-read PLANNING field is hashed, and every
   hashed content field is trigger-watched. Fields that are identity/marks
   rather than content are excluded explicitly, with the reason on the line. */
const NOT_CONTENT = new Set([
  'id',              // identity, not content
  'items',           // synthesized subquery alias, covered by item triggers
  'order_status',    // membership (openness), watched as the IN(...) transition
  'planned_date',    // membership (effective date), watched as the COALESCE pair
  'requested_date'   // membership (effective date), watched as the COALESCE pair
]);
const hashContent = hashCols.filter((c) => !NOT_CONTENT.has(c));

for (const f of hashContent) {
  ok('hashed field "' + f + '" is trigger-watched', trgFields.includes(f));
}
for (const f of trgFields.filter((f) => !['order_status', 'planned_date', 'requested_date'].includes(f))) {
  ok('trigger-watched field "' + f + '" is hashed', hashContent.includes(f));
}

/* Optimizer reads that are per-order planning content must be hashed. Reads
   that are projections of hashed fields are mapped here explicitly. */
const OPT_COVERED_BY = {
  package: 'package', custom_pieces: 'custom_pieces', service: 'service',
  expected_home: 'expected_home', time_window: 'time_window',
  time_commitment: 'time_commitment', address: 'address',
  amount_override_cents: 'amount_override_cents',
  /* 5.0H.48: the plan card shows each stop's price, so the adapter reads it.
     It is NOT independently hashed and does not need to be — amount_due_cents
     is derived from the package and the active standards revision, and BOTH of
     those are hashed. A price cannot move without one of them moving, so an
     open plan already goes stale when it should.

     Declared here rather than added to the hash so the reasoning is written
     down: adding a redundant column would look like belt-and-braces and would
     actually be a second, unexplained authority for the same fact. */
  amount_due_cents: 'package',
  id: null, customer_name: null, phone: null,  // identity/labels, not planning content
  /* items_je is the adapter-side projection of the item rows; the hash covers
     the underlying content through its GROUP_CONCAT items line, and item
     writes advance the date scope through their own 0018 triggers. */
  items_je: null,
  /* 5.0H.13: the adapter now reads the item ROWS directly, for item-derived
     service time. They ARE hashed — the hash query rolls them up as the
     `items` alias — but that alias is in NOT_CONTENT above, because it is a
     synthesized subquery rather than a column with its own trigger. Its
     invalidation comes from the 0018 order_items triggers, which is the
     stronger guarantee: an item edit bumps the planning authority directly.
     Mapped to null with that reason rather than left to fail a check whose
     shape does not fit it. */
  items: null,
  /* wood-type-1 (2026-10-24): the order's resolved wood (its own column, else the day's setting, else
     the default), attached by loadInputs. It IS hashed, in its own sections of computeInputHash — a
     `w:<order>|<wood>` line per order with its own wood and a `wood:<day's wood>` line once any wood
     is set — because the order SELECT above is pinned to the 0018 trigger's field list and 0018 is an
     applied migration. Its invalidation is migration 0111's trigger on orders.wood_type. */
  wood_effective: null,
  /* no-idle-1 (0119): what the customer ASKED for and what HSF TOLD them, attached by loadInputs
     (time-windows.mjs). The ask and an Operator-recorded TOLD window are hashed in their own sections
     of computeInputHash (`ask:` / `told:` lines; order_time_windows is not in the 0018-pinned order
     SELECT), and a HARD ask is also the order's time_commitment, which is hashed. The day-before
     texts and a driver's early-arrival answer are deliberately NOT hashed: they come after the day is
     sent, and hashing them would make every sent day read as changed when its texts go out. */
  asked_window: null,
  told_window: null
};
for (const f of optFields) {
  if (!(f in OPT_COVERED_BY)) {
    ok('optimizer reads "' + f + '" — is it planning content? then it must be hashed',
      hashContent.includes(f), { unmapped_field: f });
  } else if (OPT_COVERED_BY[f]) {
    ok('optimizer field "' + f + '" is hashed', hashContent.includes(OPT_COVERED_BY[f]));
  }
}

/* ---- 4. one effective-date expression everywhere ---- */
const EXPR = /COALESCE\((?:o|NEW|OLD)?\.?planned_date,\s*(?:o|NEW|OLD)?\.?requested_date\)/;
const eligibility = readFileSync(join(root, 'functions/_lib/eligibility.mjs'), 'utf8');
const planJs = readFileSync(join(root, 'functions/api/operator/plan.js'), 'utf8');
/* THE DAY'S FACTS MOVED (5.0H.48B, Part 4). loadInputs used to live inside
   plan.js, where suggest-assignments could not reach it — and so wrote its own
   order query, which omitted the customer's ADDRESS. Both endpoints read this
   file now, and this check follows the authority rather than the filename. */
const dayInputs = readFileSync(join(root, 'functions/_lib/day-inputs.mjs'), 'utf8');
ok('the hash uses the effective-date expression', EXPR.test(dayCommit.replace(/o\./g, 'o.')));
ok('loadInputs uses it', /COALESCE\(o\.planned_date, o\.requested_date\)/.test(dayInputs));
ok('the eligibility service uses it', /COALESCE\(o\.planned_date, o\.requested_date\)/.test(eligibility));
ok('the 0018 triggers use it (NEW and OLD)',
  /COALESCE\(NEW\.planned_date, NEW\.requested_date\)/.test(migration) &&
  /COALESCE\(OLD\.planned_date, OLD\.requested_date\)/.test(migration));

/* ---- 5. expected_home is genuinely everywhere (the founding defect) ---- */
ok('expected_home is hashed', hashCols.includes('expected_home'));
ok('expected_home is trigger-watched', trgFields.includes('expected_home'));
ok('expected_home is optimizer-read', optFields.includes('expected_home'));

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
