/* ZELLE GOES TO THE EMAIL, NEVER THE PHONE (pay-wood-1, Operator 5.0H.148.0 / Driver 4.27.0 / v99).
 *
 * Owner, Sun 2026-10-25: customers sent Zelle to HSF's texting number (404) 698-1463, which Chase refuses as a Zelle
 * ID (a VoIP line). The payment sits pending and the bank cancels it after 14 days. The only working Zelle ID is
 * highschool.firewood@gmail.com. This holds:
 *
 *   1. the Operator's money check: every Zelle a driver reports is "Confirm Zelle from <full name> $X — check Chase
 *      (highschool.firewood@gmail.com)" (VERIFY_PAYMENT, extended, not a second card); a day unconfirmed it says it may
 *      have gone to the phone number, goes HIGH, and TODAY carries the resend text; cash keeps its old words;
 *   2. TODAY draws each Zelle check as its own card (never folded into the books card or the one money card);
 *   3. WE PREFER CASH (cash-first-1, owner Tue 2026-10-27, Operator 5.0H.151.0 / Driver 4.28.0 / v101): every customer
 *      text with payment information leads with cash, "We prefer cash, paid to your driver once it's delivered.", on
 *      its own line (before the final thanks where the owner's shape ends with one): the confirmation, the day-before
 *      text and the driver's ETA text ("paid to me"). Zelle is offered only where cash did not happen: "We prefer cash.
 *      If cash won't work, you can Zelle highschool.firewood@gmail.com." (the money follow-ups, a thank-you to a stop
 *      that did not pay). Nothing says "our phone number can't receive Zelle"; no em dash, no curly quote, blank-line
 *      style;
 *   4. the Driver app: the payment page says to ask for cash first; the Zelle code screen says "Send to
 *      highschool.firewood@gmail.com" with a copy button, the phone's Zelle recipient is always the email (an older
 *      phone's saved value is replaced), and Settings says email only, never our phone number.
 *
 *   node tests/backend/zelle-check.test.mjs     (pure: no server)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { freshDb, ins } from './_memory-db.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { zelleCheck, ZELLE_EMAIL, CASH_LINE, ZELLE_FALLBACK, withCashLine, cashLine } from '../../functions/_lib/zelle.mjs';
import { presentToday } from '../../functions/_lib/today-present.mjs';
import { acknowledgmentText } from '../../functions/_lib/acknowledgment.mjs';
import { dayBeforeRouteText } from '../../functions/_lib/day-before.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const EM = /—/;
const CURLY = /[\u2018\u2019\u201C\u201D]/;
const CANT = /can.t receive Zelle/i;

console.log('\n== 1. the words ==');
eq('the one Zelle ID', ZELLE_EMAIL, 'highschool.firewood@gmail.com');
eq('the cash line, the owner\'s words', CASH_LINE, "We prefer cash, paid to your driver once it's delivered.");
eq('  said by the driver himself', cashLine({ who: 'me' }), "We prefer cash, paid to me once it's delivered.");
eq('the Zelle fallback leads with cash too', ZELLE_FALLBACK, "We prefer cash. If cash won't work, you can Zelle highschool.firewood@gmail.com.");
{
  const z = zelleCheck({ name: 'Megan Whitfield', cents: 29500, hours: 2 });
  eq('fresh: Confirm Zelle from <full name> $X, check Chase', z.summary, 'Confirm Zelle from Megan Whitfield $295.00 — check Chase (highschool.firewood@gmail.com)');
  eq('  not late', z.late, false);
  const l = zelleCheck({ name: 'Megan Whitfield', cents: 29500, hours: 25, greeting: 'Ms. Whitfield', sender: 'this is Lyle with High School Firewood.' });
  eq('a day unconfirmed: it may have gone to the phone number', l.summary,
    'Zelle from Megan Whitfield not confirmed for a day — it may have gone to the phone number. Ask them to resend to highschool.firewood@gmail.com');
  ok('  the resend text greets, signs, says the email, and never says "can\'t receive Zelle" (cash-first-1)', /^Hi Ms\. Whitfield, this is Lyle with High School Firewood\. /.test(l.text) &&
    l.text.includes('resend it to highschool.firewood@gmail.com') && /Zelle sent to a phone number does not reach us/.test(l.text) && !CANT.test(l.text) && !CURLY.test(l.text), l.text);
  ok('  blank line between lines, no em dash (a customer text)', /\n\n/.test(l.text) && !/\n[^\n]/.test(l.text.replace(/\n\n/g, '')) && !EM.test(l.text), l.text);
  eq('no amount seen: the delivery\'s amount', zelleCheck({ name: 'A B', cents: null, amountCents: 18000, hours: 1 }).amount_text, '$180.00');
  eq('withCashLine adds it once, on its own line', withCashLine(withCashLine('Hi.')), 'Hi.\n\n' + CASH_LINE);
  eq('  before the final thanks, so the thanks stays the last line', withCashLine('Hi. See you then. Thank you!', 'Thank you!'), 'Hi. See you then.\n\n' + CASH_LINE + '\n\nThank you!');
}

console.log('\n== 2. the Operator money check (VERIFY_PAYMENT, extended) ==');
{
  const { raw, db } = freshDb();
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  const entry = (id, method, name, created) => ins(raw, 'revenue_entries', { id, occurred_date: day, amount_cents: 29500, received_cents: 0,
    status: 'AWAITING_CONFIRMATION', payment_method: method, source_type: 'APP_DELIVERY', customer_name: name, data_mode: 'PRODUCTION',
    created_at: created, updated_at: created });
  entry('rev_z', 'ZELLE', 'Megan Whitfield', now);
  entry('rev_c', 'CASH', 'Daniel Prescott', now);
  await deriveObligations(db, { date: day });
  const card = (id) => raw.prepare(`SELECT summary, detail, urgency FROM operator_obligations WHERE type = 'VERIFY_PAYMENT' AND entity_id = ? AND completed_at IS NULL`).get(id);
  const z = card('rev_z');
  eq('a reported Zelle: one VERIFY_PAYMENT card in the owner\'s words', z && z.summary, 'Confirm Zelle from Megan Whitfield $295.00 — check Chase (highschool.firewood@gmail.com)');
  eq('  NORMAL while it is fresh', z && z.urgency, 'NORMAL');
  eq('  one card, not two', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE entity_id = 'rev_z' AND completed_at IS NULL`).get().n, 1);
  ok('cash keeps its own words', /^Confirm payment from Daniel Prescott$/.test((card('rev_c') || {}).summary || ''), card('rev_c'));
  const old = new Date(Date.now() - 25 * 3600000).toISOString();
  raw.prepare(`UPDATE revenue_entries SET created_at = ? WHERE id = 'rev_z'`).run(old);
  await deriveObligations(db, { date: day });
  const l = card('rev_z');
  ok('a day later: "not confirmed for a day — it may have gone to the phone number"', /^Zelle from Megan Whitfield not confirmed for a day — it may have gone to the phone number\. Ask them to resend to highschool\.firewood@gmail\.com$/.test((l || {}).summary || ''), l);
  eq('  and it is HIGH', l && l.urgency, 'HIGH');
  eq('  still one card', raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE entity_id = 'rev_z' AND completed_at IS NULL`).get().n, 1);
}

console.log('\n== 2b. TODAY: the card carries the resend text, signed by whoever looks ==');
{
  const { createHash } = await import('node:crypto');
  const today = await import('../../functions/api/operator/today.js');
  const { raw, db } = freshDb();
  const now = new Date().toISOString(), day = now.slice(0, 10);
  const sha = (x) => createHash('sha256').update(x).digest('hex');
  ins(raw, 'operator_devices', { id: 'dev_b', identity: 'BRAY', device_token_hash: sha('hsfo_test_zb'), active: 1, created_at: now });
  ins(raw, 'orders', { id: 'ord_z', canonical_key: 'kz', customer_name: 'Megan Whitfield', title: 'Ms.', phone: '404-555-0142', package: 'JUNIOR',
    service: 'STACKED', order_status: 'COMPLETED', requested_date: day, amount_due_cents: 29500, created_at: now, updated_at: now, data_mode: 'PRODUCTION' });
  const old = new Date(Date.now() - 26 * 3600000).toISOString();
  ins(raw, 'revenue_entries', { id: 'rev_z', occurred_date: day, amount_cents: 29500, received_cents: 0, status: 'AWAITING_CONFIRMATION',
    payment_method: 'ZELLE', source_type: 'APP_DELIVERY', customer_name: 'Megan Whitfield', order_id: 'ord_z', data_mode: 'PRODUCTION', created_at: old, updated_at: old });
  const res = await today.onRequestGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer hsfo_test_zb' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret' }, params: {}, waitUntil: () => {} });
  const j = await res.json();
  const cards = ((j.data || j).needs_you || []).filter((n) => n.zelle);
  eq('one Zelle card on Bray\'s TODAY', cards.length, 1);
  const c = cards[0] || {};
  ok('  a day unconfirmed: the title says it may have gone to the phone number, HARD', /^Zelle from Megan Whitfield not confirmed for a day/.test(c.title || '') && c.severity === 'HARD', c);
  ok('  the resend text: "Hi Ms. Whitfield, this is Bray with High School Firewood." and the email', !!c.zelle && /^Hi Ms\. Whitfield, this is Bray with High School Firewood\. /.test(c.zelle.text || '') &&
    (c.zelle.text || '').includes('resend it to highschool.firewood@gmail.com'), c.zelle);
  ok('  the card opens the order and is not folded away', c.order_id === 'ord_z' && !c.folded_under, c);
}

console.log('\n== 3. TODAY draws each Zelle check on its own ==');
{
  const needs = [
    { severity: 'WARN', type: 'OBLIGATION_VERIFY_PAYMENT', obligation_type: 'VERIFY_PAYMENT', entity_type: 'revenue_entry', entity_id: 'rev_z', title: 'Confirm Zelle', zelle: { late: false } },
    { severity: 'WARN', type: 'OBLIGATION_VERIFY_PAYMENT', obligation_type: 'VERIFY_PAYMENT', entity_type: 'revenue_entry', entity_id: 'rev_c', title: 'Confirm payment' }
  ];
  presentToday(needs, { today: '2031-05-18', summary: { days: 1, dates: ['2031-05-17'], from: '2031-05-17', to: '2031-05-17' },
    entryDay: new Map([['rev_z', '2031-05-17'], ['rev_c', '2031-05-17']]) });
  eq('the Zelle check is not folded into the books card; the cash one is', needs.map((n) => n.folded_under || 'OWN'), ['OWN', 'BOOKS']);
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('the Operator draws it as its own card, with COPY THE TEXT when late', /function zelleCardHtml\(nx\)/.test(op) && /if \(nx\.zelle\) return zelleCardHtml\(nx\);/.test(op) &&
    /data-act="zelle-copy">COPY THE TEXT</.test(op) && /act === 'zelle-copy'/.test(op));
  ok('  and never sweeps it into the one money card', /return !n\.zelle && (!n\.pay_later && )?!!CUSTOMER_MONEY\[/.test(op));
  const today = readFileSync(join(ROOT, 'functions/api/operator/today.js'), 'utf8');
  ok('TODAY reads the Zelle entries and signs the resend text by whoever looks', /UPPER\(COALESCE\(re\.payment_method, ''\)\) = 'ZELLE'/.test(today) && /sender: senderPhrase\(actor\)/.test(today));
}

console.log('\n== 4. every customer text with payment information leads with cash (cash-first-1) ==');
{
  const conf = acknowledgmentText({ customer_name: 'Megan Whitfield', title: 'Ms.', planned_date: '2031-05-17', time_window: '8-12' }, { actor: 'OPERATOR' });
  ok('the confirmation carries the cash line on its own line, and still ends with the thanks', conf.endsWith('\n\n' + CASH_LINE + '\n\nThanks again for choosing High School Firewood!') && !EM.test(conf), conf);
  ok('  and no Zelle at all, no curly quote, under 600 characters', !/Zelle/.test(conf) && !CURLY.test(conf) && conf.length < 600, conf.length);
  const dbt = dayBeforeRouteText({ customerName: 'Megan Whitfield', customerTitle: 'Ms.', driverFirstName: 'Rhett', rangeStart: 540, rangeEnd: 690,
    actor: 'OPERATOR', when: 'tomorrow', what: 'Junior', totalCents: 29500 });
  ok('the day-before text carries it before its final thanks', dbt.endsWith('\n\n' + CASH_LINE + '\n\nThank you!') && !EM.test(dbt), dbt);
  ok('  and no Zelle, under 600 characters', !/Zelle/.test(dbt) && dbt.length < 600, dbt.length);
  const free = dayBeforeRouteText({ customerName: 'Megan Whitfield', customerTitle: 'Ms.', driverFirstName: 'Rhett', rangeStart: 540, rangeEnd: 690,
    actor: 'OPERATOR', when: 'tomorrow', what: 'Junior', totalCents: 0 });
  ok('  a delivery with nothing to pay says nothing about paying', !free.includes('Zelle') && !free.includes('cash'), free);
  const mt = await import('../../functions/_lib/money-texts.mjs');
  const unpaid = mt.unpaidAfterDeliveryText({ greeting: 'Ms. Whitfield', actor: 'OPERATOR', driverFirst: 'Rhett', owedCents: 29500 });
  ok('the unpaid text (they were not home): cash first, then Zelle as the fallback', unpaid.includes('\n\nYour total is $295. ' + ZELLE_FALLBACK + '\n\n') && !CANT.test(unpaid), unpaid);

  const ctx = { console };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
  const H = ctx.HSF, M = H.MESSAGES;
  eq('the Driver app\'s copy of the line is the same', H.CASH_LINE, CASH_LINE);
  eq('  and of the fallback', H.ZELLE_FALLBACK, ZELLE_FALLBACK);
  ok('  no ZELLE_LINE any more', H.ZELLE_LINE === undefined);
  const eta = M.preArrival({ partOfDay: 'morning', title: 'Ms.', name: 'Megan Whitfield', driver: 'Rhett', eta: '10:05 AM', pays: true });
  ok('the ETA text ends with the cash line when they pay, said by the driver', eta.endsWith("\n\nWe prefer cash, paid to me once it's delivered.") && !EM.test(eta) && !/Zelle/.test(eta), eta);
  ok('  and nothing about paying on a stop with nothing to pay', !/Zelle|cash/.test(M.preArrival({ partOfDay: 'morning', name: 'Megan Whitfield', driver: 'Rhett', eta: '10:05 AM' })));
  ok('the thank-you draft names Zelle only when they did not pay', M.thankYouDraft({ name: 'Megan Whitfield', unpaid: true }).endsWith('\n\n' + ZELLE_FALLBACK) &&
    !/Zelle/.test(M.thankYouDraft({ name: 'Megan Whitfield' })));
  const rev = M.reviewedThankYou({ name: 'Megan Whitfield' });
  ok('the reviewed thank-you no longer carries Zelle', !/Zelle/.test(rev) && rev.includes('(404) 698-1463') && !EM.test(rev), rev);
  ok('the door agenda says we prefer cash', /we'll collect payment\. We prefer cash\./.test(M.agendaExample), M.agendaExample);
  const ref = (H.REFERENCE || []).map((r) => JSON.stringify(r.body)).join(' ');
  ok('the payment help says Zelle goes to the email, never our phone number', /ZELLE GOES TO highschool\.firewood@gmail\.com, NEVER OUR PHONE NUMBER/.test(ref));
}

console.log('\n== 5. the Driver app ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the Zelle code screen: the email big and a copy button, no "NOT our phone number" for the customer', /class="paycode-email">' \+ esc\(zelleTo\)/.test(app) &&
    !/paycode-not/.test(app) && /data-act="copy-zelle">Copy the email</.test(app));
  ok('the payment page: ask for cash first', /data-cash-first="1">Ask for cash first\. Venmo or Zelle only if they have no cash\.</.test(app));
  ok('nothing in the Driver app says "can\'t receive Zelle"', !/can\\u2019t receive Zelle|can.t receive Zelle/.test(app) && !/can\\u2019t receive Zelle|can.t receive Zelle/.test(readFileSync(join(ROOT, 'sop-data.js'), 'utf8')));
  ok('the QR is the bank\'s own code for the email', /var img = zelle \? '\.\/assets\/img\/qr-zelle\.png'/.test(app));
  ok('the recipient is always the official email', /function zelleRecipient\(\) \{ return OFFICIAL_ZELLE_EMAIL; \}/.test(app) &&
    /if \(s\.zelleRecipient !== OFFICIAL_ZELLE_EMAIL\) \{ s\.zelleRecipient = OFFICIAL_ZELLE_EMAIL;/.test(app));
  ok('  no screen reads a saved recipient any more', !/settings\.zelleRecipient\)/.test(app) && !/esc\(settings\.zelleRecipient/.test(app));
  ok('Settings never says a mobile number can receive Zelle', !/Email or U\.S\. mobile number/.test(app) && /Email only, never our phone number\./.test(app));
  ok('the ETA text is told when the stop pays; the thank-you names Zelle only when unpaid', (app.match(/pays: paymentDue\(s\)/g) || []).length === 2 &&
    /paymentDue\(s\) && r\.payMethod === 'UNPAID' && SOP\.ZELLE_FALLBACK/.test(app));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
