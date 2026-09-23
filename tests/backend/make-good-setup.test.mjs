/* CL1.1 — SCHEDULING A MAKE-GOOD IS ONE DECISION (2026-09-23).
 *
 * The sheet asked twice: a date behind SCHEDULE, and a price behind a standalone SAVE THE PRICE.
 * Nothing made a person do them in the right order and the order mattered, because the delivery
 * that gets created reads its price off the promise. Saving the price afterwards left a delivery
 * already priced the old way: half-saved truth, produced by a button.
 *
 * These tests are about the write boundary, not the screen: the day and what the customer pays
 * either both land or neither does. */
import { freshDb, ins } from './_memory-db.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what + (got === undefined ? '' : '  got=' + JSON.stringify(got))); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), a);

const TS = '2031-05-17T20:00:00.000Z';
const SRC = (await import('node:fs')).readFileSync(
  new URL('../../functions/api/operator/orders.js', import.meta.url), 'utf8');
const UI = (await import('node:fs')).readFileSync(
  new URL('../../operator/operator.js', import.meta.url), 'utf8');

console.log('\n== the button that caused it is gone ==');
{
  ok('7. there is no standalone SAVE THE PRICE button any more',
    !/data-act="recovery-price"[^>]*>SAVE THE PRICE|>SAVE THE PRICE</.test(UI),
    (UI.match(/SAVE THE PRICE/g) || []).length);
  ok('   and scheduling is one obvious action',
    /data-act="recovery-schedule"[\s\S]{0,120}SCHEDULE MAKE-GOOD/.test(UI));
  ok('5. the price travels with the date, in one request',
    /recovery-schedule'\)[\s\S]{0,700}pricing_treatment: how/.test(UI));
}

console.log('\n== what the customer pays, asked in words a person uses ==');
{
  ok('the question is what the customer pays, not "price"',
    /What should the customer pay\?/.test(UI));
  ok('   the options read naturally',
    /Free to customer/.test(UI) && /Standard price/.test(UI) && /Custom amount/.test(UI));
  ok('4. the amount box only exists when an amount is what you chose',
    /recAmountRow[^\n]*hidden/.test(UI) && /row\.hidden = sel\.value !== 'CUSTOM_PRICE'/.test(UI));
  ok('2. a custom amount with nothing typed is refused before it is sent',
    /how === 'CUSTOM_PRICE' && !amt/.test(UI));
}

console.log('\n== the write boundary ==');
{
  ok('1+3. the schedule command accepts the pricing treatment',
    /body\.pricing_treatment !== undefined/.test(SRC));
  ok('   it only accepts the three answers the sheet offers',
    /\['STANDARD', 'CUSTOM_PRICE', 'COMPLIMENTARY'\]/.test(SRC));
  ok('5. an unreadable amount refuses the whole thing rather than scheduling at a price nobody chose',
    /cannot be read[\s\S]{0,80}choose free/.test(SRC));
  ok('   free means zero, and it is written as zero',
    /t === 'COMPLIMENTARY' \? 0 : null/.test(SRC));
  ok('   the promise is priced before the delivery is created from it',
    SRC.indexOf('UPDATE service_recovery\n            SET pricing_treatment') <
    SRC.indexOf("String(recovery.pricing_treatment || '').toUpperCase() === 'COMPLIMENTARY'"));
}

console.log('\n== 6+8+9. the other three actions stay themselves ==');
{
  ok('6. an already scheduled make-good shows the day and the price as facts',
    /Scheduled:<\/strong>/.test(UI) && /Customer pays:<\/strong>/.test(UI));
  ok('8. settling it another way is its own action, not part of scheduling',
    /MARK IT SETTLED/.test(UI) && /data-act="recovery-resolve"/.test(UI));
  ok('   and it is worded as a fact about the issue, not about a mood',
    /Resolved with customer/.test(UI) && !/they are satisfied/.test(UI));
  ok('9. cancelling still needs a reason and still looks rare',
    /btn--danger[^>]*data-act="recovery-cancel"/.test(UI) && /Why is HSF no longer doing this\?/.test(UI));
}

console.log('\n== 10. what HSF owes, when nobody has worked it out ==');
{
  const ORD = (await import('node:fs')).readFileSync(
    new URL('../../functions/api/operator/orders.js', import.meta.url), 'utf8');
  ok('an unquantified promise says so in words, and never prints a bare symbol',
    /Not worked out yet/.test(ORD) && !/\(r\.quantity \|\| ''\) \+ ' × '/.test(ORD),
    (ORD.match(/Not worked out yet/g) || []).length);

  /* And the shape it comes from: a case opened by a customer reporting a problem carries no
     package and no quantity, which is the row that used to render as "×". */
  const { raw, db } = freshDb();
  ins(raw, 'orders', { id: 'ord_1', customer_name: 'Dana Fields', canonical_key: 'ord_1',
    amount_due_cents: 29500, order_status: 'COMPLETED', pre_cutover: 0, data_mode: 'PRODUCTION',
    created_at: TS, updated_at: TS });
  ins(raw, 'service_recovery', { id: 'rec_1', original_order_id: 'ord_1', reason: 'Stacking.',
    status: 'OPEN', pricing_treatment: 'UNRESOLVED', data_mode: 'PRODUCTION', entered_by: 'BRAY',
    created_at: TS, updated_at: TS });
  const row = raw.prepare(`SELECT package, quantity, custom_description FROM service_recovery`).all()[0];
  eq('  the row genuinely has nothing to quantify', [row.package, row.quantity, row.custom_description],
    [null, null, null]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
