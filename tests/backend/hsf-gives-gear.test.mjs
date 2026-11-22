/* HSF GIVES YOU: THE SHIRT, THE MOISTURE METER AND THE PAYMENT ENVELOPE (owner Bray, Sun 2026-11-22 ~3:50 PM).
 *
 * "remember we provide HSF shirt, and moisture meter, and envelope for payment, add this to the app correctly and edit
 * things correctly."
 *
 * The app said, word for word on Practice and Prepare for tomorrow, what a driver brings (his wheelbarrow, strap and
 * blower or broom) and that HSF provides none of them; it never said what HSF DOES give him. The envelope was nowhere.
 *
 *   1  sop-data.js: YOU BRING is unchanged (three must items); HSF GIVES YOU names the shirt, the meter and the envelope,
 *      each with what it is for; the barn checklist has the envelope, mapped to the server's PAYMENT_ENVELOPE; the SOP
 *      words say the envelope at the barn, at payment and at the end of the day
 *   2  the server's departure list has PAYMENT_ENVELOPE: HSF property, optional (it never holds a truck), and the phone's
 *      offline copy is the same list; the required items are unchanged
 *   3  confirming the envelope opens NO equipment_custody row (it comes back with the cash, CASH_CHECKS), while the shirt
 *      and the meter still do
 *   4  app.js: the HSF GIVES block is drawn on Practice (outside the YOU BRING tick block) and on Prepare for tomorrow
 *      (under the whole checklist, which stays); the moisture page names the meter; cash and check say the
 *      envelope; Finish the day says the envelope is what he hands in
 *
 * No server, no browser.
 *   node tests/backend/hsf-gives-gear.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { DEPARTURE_ITEMS, RETURN_ITEMS, REQUIRED_DEPARTURE, confirmStatements } from '../../functions/_lib/readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const read = (f) => readFileSync(join(ROOT, f), 'utf8');

console.log('\n== 1. the SOP data ==');
const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(read('sop-data.js'), ctx, { filename: 'sop-data.js' });
const SOP = ctx.HSF;
eq('YOU BRING is still his own three, all must', SOP.YOU_BRING.items.map((i) => i.id + ':' + !!i.must), ['barrow:true', 'strap:true', 'blower:true']);
const g = SOP.HSF_GIVES || {};
eq('HSF GIVES YOU: the shirt, the meter, the envelope', (g.items || []).map((i) => i.id), ['shirt', 'meter', 'envelope']);
eq('  titled HSF GIVES YOU', g.title, 'HSF GIVES YOU');
ok('  each says what it is for: wear the shirt, the customer tests with the meter, cash and checks in the envelope',
  /Wear it/.test(g.items[0].how) && /customer tests/.test(g.items[1].how) && /cash and check/i.test(g.items[2].how) && /end of the day/.test(g.items[2].how), g.items);
ok('  handed out at the barn, on every route, back at the end of the day', /at the barn/.test(g.text) && /every route/.test(g.text) && /end of the day/.test(g.text), g.text);
ok('  short, phone-first words: no em dash, every line under 90 characters',
  ![g.text].concat(g.items.map((i) => i.text + ': ' + i.how)).some((t) => /—|–/.test(t)) && g.items.every((i) => (i.text + ': ' + i.how).length < 90), g);
const env = SOP.START_CHECKLIST.filter((i) => i.id === 'envelope')[0];
ok('the barn checklist has the envelope, at the barn, as the server item PAYMENT_ENVELOPE', !!env && env.stage === 'barn' && env.departure === 'PAYMENT_ENVELOPE', env);
ok('  and it is not a "today" must tick (it never holds the truck)', env && !env.today && !env.required, env);
const endCash = SOP.END_CHECKLIST.filter((i) => i.id === 'cash')[0];
ok('the end-of-route list hands in the envelope with the cash and checks', /payment envelope/.test(endCash.text) && /cash and checks/.test(endCash.text), endCash);
const sopText = JSON.stringify(SOP.SECTIONS || SOP);
ok('the SOP: the barn handout names all three', /ONE HSF shirt, ONE HSF moisture meter and ONE HSF payment envelope/.test(sopText));
ok('  payment: cash and checks go straight into the envelope', /Cash and checks go straight into the HSF payment envelope/.test(sopText));
ok('  end of route: hand in the envelope', /Hand in the payment envelope with the cash and checks in it/.test(sopText));

console.log('\n== 2. the server departure list ==');
const pe = DEPARTURE_ITEMS.find((i) => i.key === 'PAYMENT_ENVELOPE');
ok('PAYMENT_ENVELOPE is on it, HSF property, optional, no custody of its own', !!pe && pe.ownership === 'HSF_OWNED' && pe.optional === true && pe.custody === false, pe);
ok('  right after the moisture meter', DEPARTURE_ITEMS.findIndex((i) => i.key === 'PAYMENT_ENVELOPE') === DEPARTURE_ITEMS.findIndex((i) => i.key === 'MOISTURE_METER') + 1);
eq('the items that hold a truck are unchanged', REQUIRED_DEPARTURE, ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM', 'MOISTURE_METER', 'LOAD_CHECKED']);
ok('the shirt and the meter are still HSF property', ['HSF_SHIRT', 'MOISTURE_METER'].every((k) => DEPARTURE_ITEMS.find((i) => i.key === k).ownership === 'HSF_OWNED'));
ok('the return list still takes the cash and checks back (the envelope comes back with them)', !!RETURN_ITEMS.find((i) => i.key === 'CASH_CHECKS' && !i.optional));
{
  const phone = await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?g=1').catch((e) => ({ err: String(e) }));
  if (phone.err) {
    ok('the phone list loads', false, phone.err);
  } else {
    const strip = (l) => l.map((i) => [i.key, i.label, i.ownership, !!i.optional, !!i.system].join('|'));
    eq('the phone\'s offline copy is the same list', strip(phone.DEPARTURE_ITEMS_LOCAL), strip(DEPARTURE_ITEMS));
  }
}

console.log('\n== 3. custody ==');
const fakeDb = { prepare: (sql) => ({ sql, bind: (...args) => ({ sql, args }), run: async () => ({}) }) };
const custodyOf = (itemKey, phase = 'DEPARTURE') => confirmStatements(fakeDb, { driverId: 'drv_zz', date: '2031-05-03', routeId: 'rt_zz',
  itemKey, state: 'CONFIRMED', actorType: 'DRIVER', actorId: 'drv_zz', writeKey: 'w_' + itemKey, phase })
  .filter((st) => /equipment_custody/.test(st.sql || '')).length;
eq('confirming the envelope at the barn opens no custody row', custodyOf('PAYMENT_ENVELOPE'), 0);
eq('  the shirt still does', custodyOf('HSF_SHIRT'), 1);
eq('  the meter still does', custodyOf('MOISTURE_METER'), 1);
eq('  and the cash and checks still close theirs at the return', custodyOf('CASH_CHECKS', 'RETURN'), 1);
ok('  the envelope is still recorded on the checklist itself', confirmStatements(fakeDb, { driverId: 'drv_zz', date: '2031-05-03', itemKey: 'PAYMENT_ENVELOPE',
  state: 'CONFIRMED', actorType: 'DRIVER', writeKey: 'w' }).some((st) => /INSERT INTO driver_readiness/.test(st.sql || '') && st.args.indexOf('HSF_OWNED') !== -1));

console.log('\n== 4. what the driver sees (app.js) ==');
const app = read('app.js');
ok('Practice: HSF GIVES YOU is drawn after the YOU BRING block, outside it', /'<\/div>' \+ hsfGivesHtml\(false\);/.test(app) && /data-gear="hsfgives"/.test(app));
ok('Prepare for tomorrow: the whole checklist (owner round 2), then the HSF GIVES block under it',
  /rdChecklistHtml\('Also bring \(tap each one\)'\),\s*\n\s*hsfGivesHtml\(true\)/.test(app));
ok('the moisture page: hand them the HSF moisture meter', /data-meter-line="1">Hand ' \+ esc\(rdFirst\(s\)\) \+ ' the HSF moisture meter\./.test(app));
ok('cash: it goes in the HSF payment envelope', /data-envelope-line="CASH">Do not count the cash in front of them\. It goes in the HSF payment envelope\./.test(app));
ok('check: it goes in the HSF payment envelope', /data-envelope-line="CHECK">Made out to High School Firewood\. It goes in the HSF payment envelope\./.test(app));
ok('Finish the day: the envelope is what you hand in', /data-envelope-line="FINISH">Keep it all in the HSF payment envelope\. The envelope is what you hand in\./.test(app));

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
