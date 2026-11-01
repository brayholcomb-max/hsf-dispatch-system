/* REPEAT REVENUE 1 and 2 — who is asked for another delivery, in what words, and what happened.
 *
 * Owner defaults 2026-09-27: timing BOTH, no discount, approval queue first. NOTHING IS SENT BY
 * HSF: this suite proves reading the queue never records a send, that only an APPROVED row can be
 * marked sent and only by I SENT IT, that a request to stop is honored for good, and that a reorder
 * after an ask is counted with the money that actually arrived.
 *
 * Repeat Revenue 2 adds:
 *   ELIGIBLE COHORT   an owner-CONFIRMED purchase_evidence_links row (migration 0083) is a paid
 *                     purchase (HISTORY_LINKED) dated by the link's real order date; LATER, REJECTED,
 *                     unpaid, canceled and free evidence never qualify; every suppression still
 *                     blocks a linked customer; an app-paid + linked customer is ONE opportunity
 *   APPROVAL          APPROVE / SKIP / HOLD / RELEASE; I SENT IT only after APPROVE
 *   CADENCE           one ask, then one follow-up a week at a good time until they answer (owner 2026-10-31);
 *                     a third message can never be drafted or recorded
 *   MEASUREMENT       eligible, approved, sent, replied, ordered, delivered, paid and reorder revenue
 *                     per opportunity (no names, no phones) and in aggregate on the GET
 *
 * Synthetic ZZ customers and 555-01xx phones only; the season is 2033-34 so no real day is touched.
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { optOutFrom, nextMessage, judge, draftFor, followUpDraftFor, salutationFor, reorderGreeting, POLICY } from '../../functions/_lib/repeat-revenue.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}

console.log('\n== what counts as "please stop" ==');
for (const s of ['STOP', 'Stop.', 'quit', 'END', 'revoke', 'opt out', 'cancel', 'UNSUBSCRIBE', 'please stop texting me',
  'Do not text this number', 'remove me', 'not interested']) ok('"' + s + '" is a request to stop', !!optOutFrom(s));
for (const s of ['stop by at 2', 'can you come at 3', 'yes, a junior please', 'can we cancel the 3pm and do 4?']) {
  ok('"' + s + '" is not a request to stop', !optOutFrom(s), optOutFrom(s));
}

console.log('\n== the words: Mr. + last name, the sender who is signed in, no discount, no em dash (pure) ==');
{
  /* owner rule 2026-10-06: "Mr. Pureton" only because Mr. is recorded (no "Mr." default). */
  const o = { customer_name: 'ZZ Wren Pureton', title: 'Mr.', trigger_model: 'ANNIVERSARY' };
  ok('Bray signs as Bray', /^Hi Mr\. Pureton, this is Bray with High School Firewood\. /.test(draftFor(o, 'BRAY').text), draftFor(o, 'BRAY'));
  ok('Lyle signs as Lyle', /^Hi Mr\. Pureton, this is Lyle with High School Firewood\. /.test(draftFor(o, 'OPERATOR').text));
  ok('nobody signed in: the company, never an invented person', /this is High School Firewood\./.test(draftFor(o, 'ADMIN').text));
  ok('a recorded Ms. is kept', /^Hi Ms\. Pureton,/.test(draftFor({ ...o, title: 'Ms.' }, 'BRAY').text));
  const f = followUpDraftFor(o, 'BRAY').text;
  ok('the follow-up greets and signs the same way', /^Hi Mr\. Pureton, this is Bray with High School Firewood\. Just following up/.test(f), f);
  /* OWNER 2026-10-08: every reorder text ends with the website on its own last line, so a past
     customer can order there. Exactly this domain, no em dash. */
  for (const [l, x] of [['ask', draftFor(o, 'BRAY')], ['ask (elapsed)', draftFor({ ...o, trigger_model: 'ELAPSED' }, 'BRAY')],
    ['follow-up', followUpDraftFor(o, 'BRAY')], ['first-name ask', draftFor({ customer_name: 'Wren' }, 'BRAY')],
    ['stored-Ms. ask', draftFor({ customer_name: 'Wren', title: 'Ms.' }, 'BRAY')], ['no-title follow-up', followUpDraftFor({ customer_name: 'Wren Pureton' }, 'BRAY')]]) {
    const lines = x.text.split('\n');
    eq(l + ': the last line is "highschoolfirewood.com" alone (reorder-easy-1: the link alone on the last line)', lines[lines.length - 1], 'highschoolfirewood.com');
    ok(l + ': the website is on its own line, after the message', lines.length === 3 && lines[1] === '' && lines[0].length > 40, x.text);
    ok(l + ': no em dash', !/\u2014/.test(x.text), x.text);
  }
  eq('the exact new reorder text', draftFor(o, 'BRAY').text,
    'Hi Mr. Pureton, this is Bray with High School Firewood. You ordered firewood from us around this time before, so I wanted to check whether you need another delivery this season. You can order anytime on our website:\n\nhighschoolfirewood.com');
  /* NAMES: one-case names are capitalised in the reorder greeting (owner: "Mr. dave", "Hi Dave") */
  eq('"dave smith", recorded Mr.', reorderGreeting({ customer_name: 'dave smith', title: 'Mr.' }).greeting, 'Hi Mr. Smith');
  eq('"DAVE SMITH", nothing recorded: an obvious first name, Mr. + the surname (owner 2026-10-12)', reorderGreeting({ customer_name: 'DAVE SMITH' }).greeting, 'Hi Mr. Smith');
  eq('"Martha Rimm", nothing recorded: Ms. Rimm', reorderGreeting({ customer_name: 'Martha Rimm' }).greeting, 'Hi Ms. Rimm');
  eq('a linked identity with a CONFIRMED surname and a one-word obvious first name: Mr. + the surname', reorderGreeting({ customer_name: 'Silas', name_from: 'IDENTITY', surname: 'mercer' }).greeting, 'Hi Mr. Mercer');
  eq('a linked identity whose surname is MISSING: the first name, never a title from the name', reorderGreeting({ customer_name: 'Silas Mercer', name_from: 'IDENTITY', surname_missing: 1 }).greeting, 'Hi Silas');
  eq('"JORDAN SMITH", nothing recorded: an ambiguous name stays the first name', reorderGreeting({ customer_name: 'JORDAN SMITH' }).greeting, 'Hi Jordan');
  eq('"dave", recorded Mr.', reorderGreeting({ customer_name: 'dave', title: 'Mr.' }).greeting, 'Hi Mr. Dave');
  eq('"dave", recorded Ms.', reorderGreeting({ customer_name: 'dave', title: 'Ms.' }).greeting, 'Hi Ms. Dave');
  eq('"DAVE", nothing recorded', reorderGreeting({ customer_name: 'DAVE' }).greeting, 'Hi Dave');
  eq('"BOB", nothing recorded', reorderGreeting({ customer_name: 'BOB' }).greeting, 'Hi Bob');
  eq('"JP", initials kept', reorderGreeting({ customer_name: 'JP' }).greeting, 'Hi JP');
  eq('"mary-kate", hyphen part capitalised', reorderGreeting({ customer_name: 'mary-kate' }).greeting, 'Hi Mary-Kate');
  eq('"wren o\'neil", recorded Mr.', reorderGreeting({ customer_name: 'wren o\'neil', title: 'Mr.' }).greeting, "Hi Mr. O'Neil");
  eq('"Wren mcdonald" mixed with a lower-case surname', reorderGreeting({ customer_name: 'Wren mcdonald', title: 'Mr.' }).greeting, 'Hi Mr. Mcdonald');
  eq('"DeShawn McDonald" kept as typed', reorderGreeting({ customer_name: 'DeShawn McDonald', title: 'Mr.' }).greeting, 'Hi Mr. McDonald');
  eq('a linked identity, surname stored lower-case with an apostrophe', reorderGreeting({ name_from: 'IDENTITY', customer_name: 'dave', surname: "o'neil", title: 'Mr.' }).greeting, "Hi Mr. O'Neil");
  eq('the follow-up capitalises the same way', followUpDraftFor({ customer_name: 'DAVE SMITH' }, 'BRAY').text.split(',')[0], 'Hi Mr. Smith');
  for (const [l, t] of [['ask', draftFor(o, 'BRAY').text], ['follow-up', f]]) {
    ok(l + ': no em dash, no discount, no offer', !/—/.test(t) && !/discount|%|\boff\b|deal|coupon|free/i.test(t), t);
  }
  /* OWNER RULE 2026-10-05 (customer-name.mjs; supersedes 10/3's "Miss Nancy"): with no surname
     known, "Mr. <First>" or "Ms. <First>" with the stored title; no title stored: the
     (owner rule 2026-10-06: every owner draft opens "Hi " + the greeting; "Hey" is gone)
     existing default, the first name alone. A confirmed surname still wins; nothing is invented. */
  ok('a first name alone, no title stored: "Hi Wren," (no guessed title)',
    /^Hi Wren, this is Bray with High School Firewood\. /.test(draftFor({ customer_name: 'Wren' }, 'BRAY').text || ''), draftFor({ customer_name: 'Wren' }, 'BRAY'));
  ok('  a stored Ms.: "Hi Ms. Wren,"', /^Hi Ms\. Wren, this is Bray with High School Firewood\. /.test(draftFor({ customer_name: 'Wren', title: 'Ms.' }, 'BRAY').text || ''),
    draftFor({ customer_name: 'Wren', title: 'Ms.' }, 'BRAY'));
  ok('  a stored Mr.: "Hi Mr. Wren," and the follow-up greets the same way',
    /^Hi Mr\. Wren, /.test(draftFor({ customer_name: 'Wren', title: 'Mr.' }, 'BRAY').text || '') &&
    /^Hi Mr\. Wren, /.test(followUpDraftFor({ customer_name: 'Wren', title: 'Mr.' }, 'BRAY').text || ''));
  ok('  no em dash in a first-name draft', !/\u2014/.test(draftFor({ customer_name: 'Wren', title: 'Ms.' }, 'BRAY').text));
  /* REORDER TEXTS ONLY (owner, 2026-10-05 night): the shared salutation keeps live main's 10/3
     behavior for every other template. Superseded 2026-10-06: one helper and one "Hi" opener everywhere. */
  /* owner rule 2026-10-06: ONE helper for every draft; a known title with a first name is "Ms. Wren"
     everywhere now (the 10/3 "Miss Wren" is gone). */
  eq('  the shared salutation is the same: "Ms. Wren"', salutationFor({ customer_name: 'Wren', title: 'Ms.' }).salutation, 'Ms. Wren');
  eq('  a stored Mrs. or Miss on a first name: "Hi Ms."', [reorderGreeting({ customer_name: 'Wren', title: 'Mrs.' }).greeting,
    reorderGreeting({ customer_name: 'Wren', title: 'Miss' }).greeting], ['Hi Ms. Wren', 'Hi Ms. Wren']);
  /* owner rule 2026-10-06: titles are Mr./Ms.; a typed legacy Mrs. reads Ms. */
  eq('  a title typed into a one-word name is a stored title ("Mrs. Wren" is a surname: Hi)', reorderGreeting({ customer_name: 'Mrs. Wren' }).greeting, 'Hi Ms. Wren');
  eq('  a Dr. on a first name is not a Mr./Ms.: the first name alone', reorderGreeting({ customer_name: 'Wren', title: 'Dr.' }).greeting, 'Hi Wren');
  eq('  a surname with a stored Ms.: "Hi Ms. Pureton"', reorderGreeting({ customer_name: 'Wren Pureton', title: 'Ms.' }).greeting, 'Hi Ms. Pureton');
  eq('  an empty name: no greeting, no draft', [reorderGreeting({ customer_name: '' }), draftFor({ customer_name: '' }, 'BRAY').blocker], [null, 'NAME_REQUIRED']);
  eq('no name at all: LAST NAME NEEDED, no words', draftFor({ customer_name: '' }, 'BRAY').ok, false);
  eq('  a household is not a first name: LAST NAME NEEDED', draftFor({ customer_name: 'The Smiths' }, 'BRAY').ok, false);
  /* owner rule 2026-10-06: a confirmed surname is used only with a KNOWN title; without one the
     greeting is the first name, never a defaulted "Mr.". */
  eq('a linked identity with a confirmed surname and a one-word name, no title: the first name',
    salutationFor({ customer_name: 'Wren', surname: 'Pureton' }).salutation, 'Wren');
  eq('  with Mr. recorded: that surname', salutationFor({ customer_name: 'Wren', surname: 'Pureton', title: 'Mr.' }).salutation, 'Mr. Pureton');
  eq('  and with no surname at all, the first name, never an invented surname',
    [salutationFor({ customer_name: 'Wren', surname: null }).salutation, salutationFor({ customer_name: 'Wren', surname: null }).lastName], ['Wren', null]);
  eq('an IDENTITY with a one-word name and a confirmed surname, no title: the first name (no crash on a null lastName)',
    salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren', surname: 'pureton' }).salutation, 'Wren');
  eq('  with Mr. recorded: that surname', salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren', surname: 'pureton', title: 'Mr.' }).salutation, 'Mr. Pureton');
  /* owner rule 2026-10-06: surname_missing means no surname is read out of the name; the first name
     is still a usable greeting. */
  eq('an IDENTITY flagged surname_missing with two words: the first name, no surname read out of the name',
    salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren Pureton', surname: null, surname_missing: 1, title: 'Mr.' }).salutation, 'Mr. Wren');
  eq('  flagged surname_missing with one word: the first name only',
    salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren', surname: null, surname_missing: 1 }).salutation, 'Wren');
  /* The importer stores surnames lower-cased; the customer never reads "Mr. pureton". */
  eq('a linked identity: the spelling comes from their own name', salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren McPureton', surname: 'mcpureton', title: 'Mr.' }).salutation, 'Mr. McPureton');
  eq('  a one-case surname is title-cased', salutationFor({ name_from: 'IDENTITY', customer_name: 'wren', surname: 'du pienaar', title: 'Mr.' }).salutation, 'Mr. Du Pienaar');
  eq('  a name that disagrees with the confirmed surname: the surname wins', salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren Other', surname: 'pureton', title: 'Mr.' }).salutation, 'Mr. Pureton');
  eq('  surname_missing, no title: the first name', salutationFor({ name_from: 'IDENTITY', customer_name: 'Wren Other', surname_missing: 1 }).salutation, 'Wren');
}

console.log('\n== cadence: one ask, then one follow-up a week at a good time until they answer (owner 2026-10-31, pure) ==');
{
  const base = { state: 'SENT_MANUALLY', sent_at: '2033-10-20T15:00:00.000Z', follow_up_at: null, response: null, converted_order_id: null };
  eq('unsent and eligible: the initial ask', nextMessage({ state: 'ELIGIBLE' }, '2033-10-20').kind, 'INITIAL');
  /* Asked Thursday 10/20: a week is Thursday 10/27; the good time is Saturday 10/29, 9 to 11 AM. */
  eq('inside the week, and before the good time: nothing', ['2033-10-25', '2033-10-28'].map((d) => nextMessage(base, d).why), ['NOT_YET', 'NOT_YET']);
  eq('at the good time: follow-up 1', [nextMessage(base, '2033-10-29').kind, nextMessage(base, '2033-10-29').number, nextMessage(base, '2033-10-29').best.words],
    ['FOLLOW_UP', 1, 'Saturday, Oct 29, 9 to 11 AM']);
  eq('  and it stays due until it is sent (no window closes)', nextMessage(base, '2033-11-20').kind, 'FOLLOW_UP');
  eq('they replied: no follow-up', nextMessage({ ...base, response: 'OTHER' }, '2033-10-31').why, 'REPLIED');
  eq('they ordered: no follow-up', nextMessage({ ...base, converted_order_id: 'ord_x' }, '2033-10-31').why, 'ORDERED');
  eq('an order is open for them: no follow-up', nextMessage({ ...base, current_reason: 'HAS_OPEN_ORDER' }, '2033-10-31').why, 'HAS_OPEN_ORDER');
  const one = { ...base, follow_up_at: '2033-10-31T15:00:00.000Z', follow_ups_sent: 1 };
  eq('a follow-up on Monday 10/31: the next one Tuesday 11/8, 5 to 7 PM, never inside the week',
    [nextMessage(one, '2033-10-31').why, nextMessage(one, '2033-11-07').why, nextMessage(one, '2033-11-08').kind, nextMessage(one, '2033-11-08').number],
    ['NOT_YET', 'NOT_YET', 'FOLLOW_UP', 2]);
  const two = { ...one, last_text_at: '2033-11-14T15:00:00.000Z', follow_ups_sent: 2 };
  eq('and a week after that, a third (until they answer)', [nextMessage(two, '2033-11-20').why, nextMessage(two, '2033-11-22').number], ['NOT_YET', 3]);
  eq('the policy: every 7 days, no fixed count', [POLICY.follow_up_every_days, POLICY.max_messages_per_season], [7, null]);
}

console.log('\n== one phone is one contact, however it bought (pure) ==');
{
  const rows = { orders: [{ id: 'ord_app', order_status: 'COMPLETED', phone: '(970) 555-0100', customer_name: 'ZZ Mia Pureboth', package: 'JUNIOR',
      ordered_at: '2032-10-15T15:00:00Z', stop_date: '2032-10-18', entry_id: 'rev_1', revenue_cents: 29500 }],
    linked: [{ link_id: 'pel_1', phone_key: '9705550100', order_date: '2031-10-20', ledger_date: '2031-10-25', package: 'SOPHOMORE',
      canonical_name: 'ZZ Mia Pureboth', surname: 'Pureboth', surname_missing: 0, due_cents: 10900, paid_cents: 13000 },
      { link_id: 'pel_2', phone_key: '9705550199', order_date: '2032-10-20', ledger_date: '2032-10-22', package: 'JUNIOR',
        canonical_name: 'ZZ Tip Pureton', surname: 'Pureton', surname_missing: 0, due_cents: 29500, paid_cents: 32000 }],
    open: [], recovery: [], owed: [], consent: [], seasonRows: [] };
  const j = judge(rows, '2033-10-20');
  const both = j.filter((x) => x.phone_key === '9705550100');
  eq('app-paid + linked is one judgement', both.length, 1);
  eq('  with both purchases and both seasons', [both[0].paid_orders, both[0].seasons_bought, both[0].evidence_kinds], [2, 2, ['APP_PAID', 'HISTORY_LINKED']]);
  eq('  named by the app record', both[0].customer_name, 'ZZ Mia Pureboth');
  const tip = j.find((x) => x.phone_key === '9705550199');
  eq('a ledger tip is never revenue: min(due, paid)', tip.last_amount_cents, 29500);
  eq('  and the linked purchase is dated by the ledger (paid) date, the anniversary by the order date', [tip.last_paid_date, tip.anniversary_date], ['2032-10-22', '2033-10-20']);
}

console.log('\n== timing (owner 2026-10-05): due 14 days before the anniversary of the LAST order (pure) ==');
{
  const P = (over = {}) => ({ orders: [], linked: [], open: [], recovery: [], owed: [], consent: [], seasonRows: [], ...over });
  const app = (id, phone, ordered, delivered, pkg = 'JUNIOR') => ({ id, order_status: 'COMPLETED', phone, customer_name: 'ZZ Tim Puretime', package: pkg,
    ordered_at: ordered + 'T15:00:00Z', stop_date: delivered, entry_id: 'rev_' + id, revenue_cents: 29500 });
  eq('the policy says 14 days before', POLICY.anniversary_lead_days, 14);
  const one = P({ orders: [app('o1', '(970) 555-0201', '2032-10-20', '2032-10-23')] });
  const at = (d) => judge(one, d)[0];
  /* OWNER CHANGE 9: every past customer is askable all season; the anniversary only names the timing. */
  eq('15 days before the anniversary: askable as a past customer, not yet by the anniversary', [at('2033-10-05').state, at('2033-10-05').trigger_model], ['ELIGIBLE', 'PAST_CUSTOMER']);
  eq('14 days before (Oct 6 for an Oct 20 order): DUE', [at('2033-10-06').state, at('2033-10-06').trigger_model, at('2033-10-06').eligible_on], ['ELIGIBLE', 'ANNIVERSARY', '2033-10-06']);
  eq('  still due on the anniversary itself', at('2033-10-20').state, 'ELIGIBLE');
  eq('  the window closes 21 days after it', [at('2033-11-10').state, at('2033-11-11').state === 'ELIGIBLE' && at('2033-11-11').trigger_model === 'ANNIVERSARY'], ['ELIGIBLE', false]);
  const two = P({ orders: [app('o2', '(970) 555-0202', '2031-09-01', '2031-09-03'), app('o3', '(970) 555-0202', '2032-11-15', '2032-11-17')] });
  eq('the anniversary is of the LAST order (Nov 15), not an earlier one (Sep 1)',
     [judge(two, '2033-09-01').map((x) => x.trigger_model)[0], judge(two, '2033-11-01').map((x) => [x.state, x.trigger_model, x.anniversary_date])[0]],
     ['PAST_CUSTOMER', ['ELIGIBLE', 'ANNIVERSARY', '2033-11-15']]);
  const again = P({ orders: [app('o4', '(970) 555-0203', '2032-10-20', '2032-10-23'), app('o5', '(970) 555-0203', '2033-07-10', '2033-07-12')] });
  const j = judge(again, '2033-10-08')[0];
  ok('ordered again this season: not due by the anniversary', j.trigger_model !== 'ANNIVERSARY' && j.anniversary_date === null && j.ordered_this_season === true, j);
  const sup = P({ orders: [app('o6', '(970) 555-0204', '2032-10-20', '2032-10-23')], open: [{ phone: '(970) 555-0204' }] });
  eq('every suppression still holds (an open order)', judge(sup, '2033-10-08')[0].suppress_reason, 'HAS_OPEN_ORDER');
  const owed = P({ orders: [app('o7', '(970) 555-0205', '2032-10-20', '2032-10-23')], owed: [{ phone: '(970) 555-0205' }] });
  eq('  money owed', judge(owed, '2033-10-08')[0].suppress_reason, 'BALANCE_OWED');
  const out = P({ orders: [app('o8', '(970) 555-0206', '2032-10-20', '2032-10-23')], consent: [{ phone_key: '9705550206', action: 'OPT_OUT' }] });
  eq('  opted out', judge(out, '2033-10-08')[0].suppress_reason, 'OPTED_OUT');
  eq('  never two texts inside a week', nextMessage({ state: 'SENT_MANUALLY', sent_at: '2033-10-08T15:00:00Z', follow_up_at: '2033-10-19T15:00:00Z', reminder_at: '2033-11-03T15:00:00Z', follow_ups_sent: 2 }, '2033-11-05').why, 'NOT_YET');
  eq('  the first follow-up opens a week after the ask (Saturday 10/8 -> Saturday 10/15)', [nextMessage({ state: 'SENT_MANUALLY', sent_at: '2033-10-08T15:00:00Z' }, '2033-10-14').why,
    nextMessage({ state: 'SENT_MANUALLY', sent_at: '2033-10-08T15:00:00Z' }, '2033-10-15').kind], ['NOT_YET', 'FOLLOW_UP']);
}

console.log('\n== delivered this season (reorder-season-1, owner 2026-10-27): never "it has been a little while" (pure) ==');
{
  const P = (over = {}) => ({ orders: [], linked: [], open: [], recovery: [], owed: [], consent: [], seasonRows: [], ...over });
  const o = (id, phone, delivered, { pkg = 'JUNIOR', name = 'ZZ Chas Seasonbangs', address = '12 Zseason Rd, Cumming', status = 'COMPLETED', ordered = null } = {}) =>
    ({ id, order_status: status, phone, customer_name: name, package: pkg, address,
       ordered_at: (ordered || delivered) + 'T15:00:00Z', stop_date: status === 'COMPLETED' ? delivered : null, entry_id: 'rev_' + id, revenue_cents: 29500 });
  /* The Chas Ballingham case: a Junior delivered Oct 3 of this season, a reorder text on Oct 27 (24 days later). */
  const chas = P({ orders: [o('s1', '(970) 555-0301', '2026-10-03')] });
  const c27 = judge(chas, '2026-10-27')[0];
  eq('a Junior delivered 10/3 is NOT asked on 10/27: SUPPRESSED, DELIVERED_THIS_SEASON', [c27.state, c27.suppress_reason], ['SUPPRESSED', 'DELIVERED_THIS_SEASON']);
  eq('  still not on 12/1 (59 days)', judge(chas, '2026-12-01')[0].suppress_reason, 'DELIVERED_THIS_SEASON');
  const c60 = judge(chas, '2026-12-02')[0];
  eq('  60 days later (12/2) the Junior is burned through: ELAPSED, never PAST_CUSTOMER', [c60.state, c60.trigger_model, c60.eligible_on, c60.window_closes_on],
    ['ELIGIBLE', 'ELAPSED', '2026-12-02', '2027-06-30']);
  const words = draftFor({ ...c60, customer_name: 'Chas Ballingham', title: 'Mr.' }, 'OPERATOR').text;
  eq('  the words are true: the month of the delivery, no "a little while"', words,
    "Hi Mr. Ballingham, this is Lyle with High School Firewood. Hope the wood from October has kept you warm. Running low? We'd be glad to bring more whenever you're ready. You can order anytime on our website:\n\nhighschoolfirewood.com");
  ok('  plain quotes, no em dash, under 600 characters', !/[\u2018\u2019\u201C\u201D\u2014]/.test(words) && words.length < 600 && !/little while/.test(words), words);
  const soph = P({ orders: [o('s2', '(970) 555-0302', '2026-10-03', { pkg: 'SOPHOMORE' })] });
  eq('a Sophomore waits its own 45 days', [judge(soph, '2026-11-16')[0].suppress_reason, judge(soph, '2026-11-17')[0].trigger_model], ['DELIVERED_THIS_SEASON', 'ELAPSED']);
  /* The same person on a second phone, or under the same address, or the same name. */
  const second = P({ orders: [o('s3a', '(970) 555-0303', '2025-10-05', { ordered: '2025-10-01' }), o('s3b', '(970) 555-0304', '2026-10-03')] });
  const s3 = judge(second, '2026-10-27').find((x) => x.phone_key === '9705550303');
  eq('a second phone (same address and name) delivered this season: the old phone is suppressed too, not ANNIVERSARY', [s3.state, s3.suppress_reason], ['SUPPRESSED', 'DELIVERED_THIS_SEASON']);
  const byAddr = P({ orders: [o('s4a', '(970) 555-0305', '2025-10-05', { name: 'ZZ Pat Oldsheet' }), o('s4b', '(970) 555-0306', '2026-10-03', { name: 'ZZ Kim Newname' })] });
  eq('  matched by the address alone', judge(byAddr, '2026-10-27').find((x) => x.phone_key === '9705550305').suppress_reason, 'DELIVERED_THIS_SEASON');
  const byName = P({ orders: [o('s5a', '(970) 555-0307', '2025-10-05', { address: '9 Zother Ln, Cumming' }), o('s5b', '(970) 555-0308', '2026-10-03', { address: '44 Zthird Dr, Cumming' })] });
  eq('  matched by the name alone', judge(byName, '2026-10-27').find((x) => x.phone_key === '9705550307').suppress_reason, 'DELIVERED_THIS_SEASON');
  const coming = P({ orders: [o('s6a', '(970) 555-0309', '2025-10-05')], open: [{ phone: '(970) 555-0310', address: '12 Zseason Road, Cumming GA', customer_name: 'Someone Else' }] });
  eq('  an order coming on another phone at the same address ("Road" = "Rd"): HAS_OPEN_ORDER', judge(coming, '2026-10-27')[0].suppress_reason, 'HAS_OPEN_ORDER');
  /* A last-season-only customer is unchanged: askable, as before. */
  const last = P({ orders: [o('s7', '(970) 555-0311', '2025-12-10', { address: '7 Zlast Ct, Cumming', name: 'ZZ Lou Lastseason' })] });
  const l7 = judge(last, '2026-10-27')[0];
  eq('a last-season-only customer is unchanged: ELIGIBLE as a past customer', [l7.state, l7.trigger_model, l7.suppress_reason || null], ['ELIGIBLE', 'PAST_CUSTOMER', null]);
  ok('  and keeps the past-customer words', /It has been a little while since your last delivery/.test(draftFor({ ...l7, title: 'Mr.' }, 'OPERATOR').text));
  const canceled = P({ orders: [o('s8a', '(970) 555-0312', '2025-10-05', { address: '8 Zcancel Way', name: 'ZZ Cy Cancelone' }),
    o('s8b', '(970) 555-0312', '2026-10-03', { status: 'CANCELED', address: '8 Zcancel Way', name: 'ZZ Cy Cancelone' })] });
  /* 2026-08-29 was the history import's stamp AND a real delivery Saturday: an app order's 8/29 is real. */
  const aug29 = P({ orders: [o('s9', '(970) 555-0313', '2026-08-29', { address: '29 Zaug Way', name: 'ZZ Al Augtwentynine' })] });
  eq('an app delivery on 8/29 counts (Junior: suppressed on 10/27, ELAPSED from 10/28)',
    [judge(aug29, '2026-10-27')[0].suppress_reason, judge(aug29, '2026-10-28')[0].trigger_model], ['DELIVERED_THIS_SEASON', 'ELAPSED']);
  ok('  a canceled order this season is not a delivery', judge(canceled, '2026-10-27')[0].suppress_reason !== 'DELIVERED_THIS_SEASON', judge(canceled, '2026-10-27')[0]);
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('NOT RUN (server part) — no dev server'); console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(1);
}

const stamp = String(Date.now()).slice(-6);
const AS_OF = '2033-10-20';
/* 7xx, not 9xx: legacy-links-endpoint (earlier in gate order, same database) also draws its area code as
   '9' + two clock digits with 555-01NN lines, so one run in a hundred the two suites shared phones and this one
   read the other's ledger links (release-f gate, 8a1b9d3: "order form and paid ledger agree", UNIQUE
   idempotency_key). A different first digit keeps the two suites apart for good. */
const area = '7' + stamp.slice(-2);
const phone = (n) => '(' + area + ') 555-01' + String(n).padStart(2, '0');
const pk = (n) => phone(n).replace(/\D/g, '');
async function paidCustomer(n, name, pkg, ordered, delivered, amount) {
  const made = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr-' + stamp + '-' + n,
    /* owner rule 2026-10-06: the app customers have Mr. recorded, so their texts say "Mr." + surname. */
    customer_name: name, title: 'Mr.', phone: phone(n), address: n + ' Zrr Way, Cumming', service: 'STACKED',
    requested_date: delivered, items: [{ package: pkg, quantity: 1 }] } });
  const id = made.data && made.data.order_id;
  sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(id)}`);
  sql(`UPDATE raw_order_sources SET source_timestamp = ${lit(ordered + 'T15:00:00.000Z')} WHERE canonical_order_id = ${lit(id)}`);
  const pd = await req('/api/operator/past-delivery', { body: { order_id: id, delivered_on: delivered,
    /* Paid in full at whatever the order costs in this database. An earlier suite can leave a
       different Junior price behind, and paying $295 against $305 is (rightly) money still owed. */
    payment_state: 'PAID', payment_method: 'CASH', reason: 'repeat-revenue fixture' } });
  if (!pd.data || !pd.data.recorded) console.log('fixture failed', n, JSON.stringify(pd.data).slice(0, 300));
  return id;
}
/* An owner-approved link, written the way migration 0083 holds it (the import endpoint is proven by
   its own suite). One ledger row, the phone's identity, and the link in the given state. */
const BATCH = 'zz-rr2-' + stamp;
let ledgerIdx = 700000 + Number(stamp) * 20;
function linked(n, { name, surname, surnameMissing = 0, orderDate, ledgerDate, pkg = 'JUNIOR', due = 29500, paid = 29500,
  state = 'CONFIRMED', canceled = 0, free = 0, noContact = 0 }) {
  const idx = ledgerIdx++, hash = (Number(stamp) * 31 + idx).toString(16).padStart(8, '0').slice(-8);
  const fp = 'ledger:zz:r' + idx + ':' + hash, sub = 'form row FORM-ROW-ZZ' + stamp + n, ts = '2033-01-01T00:00:00.000Z';
  const decision = state === 'CONFIRMED' ? 'YES' : state === 'LATER' ? 'REVIEW' : 'NO';
  sql(`INSERT INTO legacy_ledger_rows (id, fingerprint, ledger_tab, ledger_row_index, content_hash, ledger_date, due_cents, paid_cents,
         canceled, free, no_contact, source, decisions_sha256, decided_by, decided_at, import_batch, provenance, created_at)
       VALUES ('llr_zz${stamp}_${n}', ${lit(fp)}, 'zz', ${idx}, '${hash}', ${lit(ledgerDate)}, ${due}, ${paid}, ${canceled}, ${free}, ${noContact},
         'ZZ_TEST', 'zz', 'BRAY', ${lit(ts)}, ${lit(BATCH)}, '{}', ${lit(ts)})`);
  const idn = 'cid_zz' + stamp + '_' + n;
  if (!Number(sql(`SELECT COUNT(*) FROM customer_identities WHERE phone_key = '${pk(n)}'`))) {
    sql(`INSERT INTO customer_identities (id, phone_key, canonical_name, surname, surname_missing, name_source, evidence_keys,
           decisions_sha256, decided_by, decided_at, import_batch, provenance, created_at, updated_at)
         VALUES (${lit(idn)}, '${pk(n)}', ${lit(name)}, ${lit(surnameMissing ? null : String(surname).toLowerCase())}, ${surnameMissing}, 'ORDER_FORM', '[]',
           'zz', 'BRAY', ${lit(ts)}, ${lit(BATCH)}, '{}', ${lit(ts)}, ${lit(ts)})`);
  }
  const identity = sql(`SELECT id FROM customer_identities WHERE phone_key = '${pk(n)}'`);
  sql(`INSERT INTO purchase_evidence_links (id, phone_key, identity_id, submission_key, ledger_fingerprint, decision_key, order_date, package,
         bucket, why, name_source, state, decision, owner_confirmed, decisions_sha256, decided_by, decided_at, import_batch, provenance,
         created_at, updated_at)
       VALUES ('pel_zz${stamp}_${n}', '${pk(n)}', ${lit(identity)}, ${lit(sub)}, ${lit(fp)}, ${lit(sub + '|' + fp)}, ${lit(orderDate)}, ${lit(pkg)},
         'HIGH_CONFIDENCE', 'zz fixture', 'ORDER_FORM', '${state}', '${decision}', 1, 'zz', 'BRAY', ${lit(ts)}, ${lit(BATCH)}, '{}', ${lit(ts)}, ${lit(ts)})`);
}
const queue = async (asOf = AS_OF) => (await req('/api/operator/repeat-revenue?as_of=' + asOf)).data;
const act = (id, action, extra = {}, asOf = AS_OF) => req('/api/operator/repeat-revenue?as_of=' + asOf, { body: { id, action, ...extra } });
const find = (q, name) => (q.opportunities || []).find((o) => o.customer_name === name);
const rowOf = (n) => sql(`SELECT state || '|' || COALESCE(suppress_reason, '') || '|' || evidence FROM reorder_opportunities WHERE phone_key = '${pk(n)}' AND season = '2033-34'`);
const rowsFor = (n) => Number(sql(`SELECT COUNT(*) FROM reorder_opportunities WHERE phone_key = '${pk(n)}'`));
const sentCount = () => Number(sql(`SELECT COUNT(*) FROM communication_events WHERE type IN ('REORDER_ASK_SENT','REORDER_FOLLOW_UP_SENT','REORDER_REMINDER_SENT')`));

/* App customers (Repeat Revenue 1). */
const A = 'ZZ Ann Rrsmith' + stamp, B = 'ZZ' + stamp, C = 'ZZ Dan Rropen' + stamp, D = 'ZZ Eve Rrfix' + stamp,
  F = 'ZZ Gus Rrlapse' + stamp, G = 'ZZ Hal Rrsoon' + stamp;
await paidCustomer(1, A, 'JUNIOR', '2032-10-15', '2032-10-18', 295);
await paidCustomer(2, B, 'SOPHOMORE', '2032-10-12', '2032-10-14', 109);
await paidCustomer(3, C, 'JUNIOR', '2032-10-10', '2032-10-12', 295);
await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr-open-' + stamp, customer_name: C,
  phone: phone(3), address: '3 Zrr Way, Cumming', service: 'STACKED', requested_date: '2033-11-01',
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
const dId = await paidCustomer(4, D, 'JUNIOR', '2032-10-16', '2032-10-19', 295);
sql(`INSERT INTO service_recovery (id, original_order_id, reason, status, data_mode, entered_by, created_at, updated_at)
     VALUES ('rec_rr_${stamp}', ${lit(dId)}, 'fixture: wood was wet', 'OPEN', 'PRODUCTION', 'TEST', '2033-01-01', '2033-01-01')`);
await paidCustomer(6, F, 'JUNIOR', '2033-08-10', '2033-08-15', 295);
await paidCustomer(7, G, 'JUNIOR', '2033-10-05', '2033-10-10', 295);

/* Linked customers (Repeat Revenue 2): every one of them ordered around this time last season, so
   anyone who is NOT asked is not asked for the reason under test. */
/* owner rule 2026-10-06: a linked identity carries no title, so it is greeted by its first name; the
   fixture's first name is "Lee" (a "ZZ" prefix would be read as the first name). */
const LN = (tag) => 'Lee Rr' + tag + stamp;
const around = { orderDate: '2032-10-18', ledgerDate: '2032-10-22' };
linked(20, { name: LN('linked'), surname: 'Rrlinked' + stamp, ...around });
linked(21, { name: LN('held'), surname: 'Rrheld' + stamp, ...around, pkg: 'SENIOR', due: 42500, paid: 42500 });
linked(22, { name: LN('skip'), surname: 'Rrskip' + stamp, ...around });
/* owner rule 2026-10-06: surname_missing reads no surname out of the name, and a first word that is
   not a first name (letters only) leaves nothing usable: CUSTOMER NAME REQUIRED. */
linked(23, { name: 'ZZ' + stamp + ' Solo', surnameMissing: 1, ...around });
linked(24, { name: LN('later'), surname: 'Rrlater' + stamp, ...around, state: 'LATER' });
linked(25, { name: LN('rejected'), surname: 'Rrrejected' + stamp, ...around, state: 'REJECTED' });
linked(26, { name: LN('unpaid'), surname: 'Rrunpaid' + stamp, ...around, paid: 0 });
linked(27, { name: LN('canceled'), surname: 'Rrcanceled' + stamp, ...around, canceled: 1 });
linked(28, { name: LN('free'), surname: 'Rrfree' + stamp, ...around, free: 1 });
const before = await queue();
linked(29, { name: LN('old'), surname: 'Rrold' + stamp, orderDate: '2032-04-10', ledgerDate: '2032-04-12' });
linked(30, { name: LN('nocontact'), surname: 'Rrnocontact' + stamp, ...around, noContact: 1 });
for (const [n, tag] of [[31, 'optout'], [32, 'wrongnum'], [33, 'recovery'], [34, 'owed'], [35, 'openorder'], [36, 'follow'], [37, 'lapse']]) {
  linked(n, { name: LN(tag), surname: 'Rr' + tag + stamp, ...around });
}
/* App-paid AND linked on one phone: one person, one opportunity. */
await paidCustomer(40, 'ZZ Mo Rrboth' + stamp, 'JUNIOR', '2032-10-15', '2032-10-18', 295);
linked(40, { name: 'ZZ Mo Rrboth' + stamp, surname: 'Rrboth' + stamp, orderDate: '2031-10-20', ledgerDate: '2031-10-24', pkg: 'SOPHOMORE', due: 10900, paid: 10900 });

console.log('\n== the queue: who is asked, and in what words ==');
const s0 = sentCount();
const q1 = await queue();
eq('the season is named July to June', q1.season, '2033-34');
const a = find(q1, A), b = find(q1, B), f = find(q1, F);
ok('a customer who ordered around this time last season is offered', !!a && a.trigger_model === 'ANNIVERSARY', a);
ok('  the text says "Mr." and the last name, never the first name',
  a && /^Hi Mr\. Rrsmith\d*, this is .*High School Firewood\. You ordered firewood from us around this time before/.test(a.draft), a && a.draft);
ok('  the row names the customer as Mr. + last name', a && a.customer === 'Mr. Rrsmith' + stamp, a && a.customer);
ok('  the text has no em dash and promises no discount', a && !/—/.test(a.draft) && !/discount|%|off\b/i.test(a.draft));
ok('  and ends with the website on its own last line', a && a.draft.split('\n').pop() === 'highschoolfirewood.com', a && a.draft);
ok('  and says why, in words', a && a.why.some((w) => /^Last order: Oct 2032$/.test(w)) && !a.why.some((w) => /Junior|Sophomore|Freshman|Senior/.test(w)) && a.why.some((w) => /due 14 days before Oct 15, when they ordered last season/.test(w)), a && a.why);
eq('  last purchase month, package and the suggested package (same as last)',
  a && [a.last_purchase_month, a.package, a.suggested_package_words], ['Oct 2032', 'Junior', 'Junior (same as last time)']);
ok('  and the reason eligible, in words', a && /^Paid for firewood in Oct 2032, in the app\. Last season they ordered around Oct 15; due from 14 days before that \(Oct 1\), and they have not ordered again this season\. Clear to ask: nothing owed, no open order or service issue, no stop request/.test(a.reason), a && a.reason);
eq('  it waits for the owner: ELIGIBLE, not approved', a && a.state, 'ELIGIBLE');
ok('a customer with no usable name (no first name, no surname) is offered with no draft: CUSTOMER NAME REQUIRED',
  !!b && b.draft === null && /CUSTOMER NAME REQUIRED/.test(b.blocker || '') && b.customer === null, b);
ok('a customer who has burned through a Junior since August is offered by time since last order',
  !!f && f.trigger_model === 'ELAPSED' && /Hope the wood from August has kept you warm\. Running low\?/.test(f.draft || '') && !/little while/.test(f.draft || ''), f);
ok('a customer with an order already coming is not asked', !find(q1, C));
ok('a customer with an open service issue is not asked', !find(q1, D));
ok('a customer delivered 10 days ago is not asked yet', !find(q1, G));
ok('the reasons are counted', (q1.not_asked.HAS_OPEN_ORDER || 0) >= 1 && (q1.not_asked.OPEN_SERVICE_ISSUE || 0) >= 1 && (q1.not_asked.TOO_SOON || 0) >= 1, q1.not_asked);
/* OWNER CHANGE 9 priority: equal one-order Juniors, so the more recent season (F ordered this August) comes first. */
ok('among equal one-order Juniors the most recent season ranks first',
  q1.opportunities.findIndex((o) => o.customer_name === F) < q1.opportunities.findIndex((o) => o.customer_name === A));
ok('the queue carries today\'s batch (25 a day unless the owner changed it)', q1.batch && Number.isInteger(q1.batch.size) && q1.batch.size >= 1 &&
  q1.opportunities.every((o) => typeof o.in_batch === 'boolean'), q1.batch);
eq('reading the queue sent nothing', sentCount(), s0);
await queue();
eq('reading it twice creates no second opportunity', sql(`SELECT COUNT(*) FROM reorder_opportunities WHERE phone_key = '${pk(1)}'`), '1');
eq('  and still sent nothing', sentCount(), s0);

console.log('\n== last season\'s linked customers (HISTORY_LINKED) ==');
const l = find(q1, LN('linked'));
ok('a CONFIRMED linked customer is eligible, around this time last season', !!l && l.trigger_model === 'ANNIVERSARY' && l.evidence === 'HISTORY_LINKED', l);
eq('  one row, HISTORY_LINKED, dated by the link (ledger date of the paid order)',
  [rowOf(20), sql(`SELECT last_paid_date || '|' || anniversary_date || '|' || last_amount_cents FROM reorder_opportunities WHERE phone_key = '${pk(20)}'`)],
  ['ELIGIBLE||HISTORY_LINKED', '2032-10-22|2033-10-18|29500']);
ok('  greeted by the first name (no title is known for a linked identity), signed by whoever is signed in', l && l.customer === 'Lee' && /^Hi Lee, this is .*High School Firewood\. You ordered firewood/.test(l.draft), l && l.draft);
ok('  and the reason says the order form and the paid ledger agree', l && /order form and your paid ledger agree \(you confirmed the match\)/.test(l.reason), l && l.reason);
const solo = (q1.opportunities || []).find((o) => o.customer_name === 'ZZ' + stamp + ' Solo');
ok('a linked customer flagged with no surname and no usable first name: CUSTOMER NAME REQUIRED, no words, even with two words in the name', !!solo && solo.draft === null && solo.customer === null, solo);
eq('  and it cannot be approved', (await act(solo.id, 'APPROVE')).status, 400);
/* OWNER CHANGE 9: every contact with a phone, not only paid purchases. A REJECTED link adds nothing
   (it never resurrects what the owner rejected); money a ledger row says is unpaid is money owed. */
eq('a REJECTED link never qualifies: no opportunity', rowsFor(25), 0);
eq('an unpaid ledger row is money owed: no opportunity', rowsFor(26), 0);
eq('a LATER (parked) link\'s form submission is a contact, with no money', [rowOf(24), sql(`SELECT COALESCE(last_paid_date, 'none') || '|' || last_amount_cents FROM reorder_opportunities WHERE phone_key = '${pk(24)}'`)],
  ['ELIGIBLE||HISTORY_FORM', 'none|0']);
for (const [n, what] of [[27, 'a canceled ledger row'], [28, 'a free ledger row']]) {
  eq(what + ': a contact, never revenue', [rowOf(n), sql(`SELECT COALESCE(last_paid_date, 'none') || '|' || last_amount_cents FROM reorder_opportunities WHERE phone_key = '${pk(n)}'`)],
    ['ELIGIBLE||HISTORY_LINKED', 'none|0']);
}
const free = find(q1, LN('free'));
ok('  and its reason never says "Paid"', free && /^Ordered from HSF in Oct 2032 \(an order form you matched to your ledger; no payment on record\)\./.test(free.reason) && !/Paid/.test(free.reason), free && free.reason);
const qm = (q1.opportunities || []).filter((o) => o.customer_name === 'ZZ Mo Rrboth' + stamp);
eq('an app-paid + linked customer is ONE opportunity, not two', [qm.length, rowsFor(40)], [1, 1]);
ok('  that knows both purchases', qm[0] && qm[0].evidence_kinds.join(',') === 'APP_PAID,HISTORY_LINKED' && /in the app, and last season's order form and paid ledger agree/.test(qm[0].reason), qm[0]);
eq('  two paid orders in two seasons', sql(`SELECT paid_orders || '|' || seasons_bought FROM reorder_opportunities WHERE phone_key = '${pk(40)}'`), '2|2');

console.log('\n== every suppression still blocks a linked customer ==');
eq('no 18-month cutoff any more (owner change 9): a purchase from April 2032 is offered', rowOf(29), 'ELIGIBLE||HISTORY_LINKED');
ok('  and nothing is counted as OUTSIDE_18_MONTHS', !q1.not_asked.OUTSIDE_18_MONTHS, q1.not_asked);
eq('the owner\'s ledger says no contact: never offered', rowsFor(30), 0);
ok('  counted as NO_CONTACT', (q1.not_asked.NO_CONTACT || 0) > (before.not_asked.NO_CONTACT || 0), q1.not_asked);
for (const n of [31, 32, 33, 34, 35]) eq('linked customer ' + n + ' starts eligible', rowOf(n), 'ELIGIBLE||HISTORY_LINKED');
await req('/api/operator/repeat-revenue', { body: { phone: phone(31), action: 'STOP' } });
const wrongId = find(q1, LN('wrongnum')).id;
await act(wrongId, 'REPLY', { text: 'wrong number', answer: 'OTHER' });
async function completedOrder(n, name) {
  const made = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr2-' + stamp + '-' + n, customer_name: name,
    phone: phone(n), address: n + ' Zrr Way, Cumming', service: 'STACKED', requested_date: '2033-06-01', items: [{ package: 'JUNIOR', quantity: 1 }] } });
  sql(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ${lit(made.data.order_id)}`);
  return made.data.order_id;
}
const recOrder = await completedOrder(33, LN('recovery'));
sql(`INSERT INTO service_recovery (id, original_order_id, reason, status, data_mode, entered_by, created_at, updated_at)
     VALUES ('rec_rr2_${stamp}', ${lit(recOrder)}, 'fixture: short load', 'OPEN', 'PRODUCTION', 'TEST', '2033-06-02', '2033-06-02')`);
const owedOrder = await completedOrder(34, LN('owed'));
/* customer_name and description are filled as a real entry's are: a row with both NULL makes the
   business export's revenue.csv lead with empty unquoted fields, which backend/business-export's
   '","' split reads as a non-dollar amount when it runs after this suite. */
sql(`INSERT INTO revenue_entries (id, occurred_date, customer_name, description, amount_cents, received_cents, status, source_type, order_id, created_at, updated_at)
     VALUES ('rev_rr2_${stamp}', '2033-06-01', ${lit(LN('owed'))}, 'fixture: balance owed', 29500, 0, 'UNPAID', 'ZZ_TEST', ${lit(owedOrder)}, '2033-06-01', '2033-06-01')`);
await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr2-open-' + stamp, customer_name: LN('openorder'),
  phone: phone(35), address: '35 Zrr Way, Cumming', service: 'STACKED', requested_date: '2033-11-05', items: [{ package: 'JUNIOR', quantity: 1 }] } });
const q2 = await queue();
eq('opted out: suppressed', rowOf(31), 'SUPPRESSED|OPTED_OUT|HISTORY_LINKED');
eq('wrong number: suppressed', rowOf(32), 'SUPPRESSED|WRONG_NUMBER|HISTORY_LINKED');
eq('an open service issue: suppressed', rowOf(33), 'SUPPRESSED|OPEN_SERVICE_ISSUE|HISTORY_LINKED');
eq('money still owed: suppressed', rowOf(34), 'SUPPRESSED|BALANCE_OWED|HISTORY_LINKED');
eq('an order already open: suppressed', rowOf(35), 'SUPPRESSED|HAS_OPEN_ORDER|HISTORY_LINKED');
ok('  and none of them is in the queue', [31, 32, 33, 34, 35].every((n) => !(q2.opportunities || []).some((o) => o.phone && o.phone.replace(/\D/g, '') === pk(n))));
sql(`UPDATE service_recovery SET status = 'FULFILLED' WHERE id = 'rec_rr2_${stamp}'`);
await queue();
eq('the service issue put right: they come back, and need approving again', rowOf(33), 'ELIGIBLE||HISTORY_LINKED');
await req('/api/operator/repeat-revenue', { body: { phone: phone(33), action: 'STOP', text: 'STOP' } });
sql(`UPDATE service_recovery SET status = 'OPEN' WHERE id = 'rec_rr2_${stamp}'`);
sql(`UPDATE service_recovery SET status = 'FULFILLED' WHERE id = 'rec_rr2_${stamp}'`);
await queue();
eq('  but an opt-out is for good', rowOf(33), 'SUPPRESSED|OPTED_OUT|HISTORY_LINKED');

console.log('\n== the owner decides: APPROVE, SKIP, HOLD ==');
const early = await act(find(q1, A).id, 'SENT');
eq('I SENT IT before APPROVE is refused, nothing recorded', [early.status, sentCount()], [400, s0]);
const bNo = await act(b.id, 'APPROVE');
eq('a row with no last name cannot be approved', bNo.status, 400);
const ap = await act(a.id, 'APPROVE');
eq('APPROVE works', ap.data && ap.data.approved, true);
ok('  it is stored: APPROVED, when and by whom', /^APPROVED\|1\|(OPERATOR|BRAY|ADMIN)$/.test(sql(`SELECT state || '|' || (approved_at IS NOT NULL) || '|' || approved_by FROM reorder_opportunities WHERE id = ${lit(a.id)}`)));
eq('  approving sent nothing', sentCount(), s0);
const qa = await queue();
eq('  it stays on the card, APPROVED, with the same words', [find(qa, A).state, find(qa, A).draft], ['APPROVED', a.draft]);
const held = find(q1, LN('held'));
eq('HOLD takes it off the queue', (await act(held.id, 'HOLD')).data.on_hold, true);
const qh = await queue();
ok('  into ON HOLD, still ELIGIBLE and still with its words', !find(qh, LN('held')) && (qh.on_hold || []).some((o) => o.id === held.id && o.draft),
  qh.on_hold);
eq('  suggested package is the last one', (qh.on_hold || []).find((o) => o.id === held.id).suggested_package, 'Senior');
eq('RELEASE puts it back', [(await act(held.id, 'RELEASE')).data.on_hold, !!find(await queue(), LN('held'))], [false, true]);
/* reorder-season-1: a held row the rules now suppress can still have its hold released; the suppression still decides. */
await act(held.id, 'HOLD');
sql(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = 'DELIVERED_THIS_SEASON' WHERE id = ${lit(held.id)}`);
const relSup = await act(held.id, 'RELEASE');
eq('RELEASE clears the hold on a SUPPRESSED row, which stays suppressed until the rules say otherwise',
  [relSup.status, sql(`SELECT state || '|' || COALESCE(blocker, '') FROM reorder_opportunities WHERE id = ${lit(held.id)}`)], [200, 'SUPPRESSED|']);
eq('  HOLD on a suppressed row is still refused', (await act(held.id, 'HOLD')).status, 400);
await queue();
eq('  the next read brings it back ELIGIBLE (nothing suppresses it really)', sql(`SELECT state FROM reorder_opportunities WHERE id = ${lit(held.id)}`), 'ELIGIBLE');
const sk = await act(find(q1, LN('skip')).id, 'SKIP', { reason: 'moved away' });
eq('SKIP removes it for the season, sending nothing', [sk.data.skipped, !!find(await queue(), LN('skip')), sentCount()], [true, false, s0]);
eq('  stored as SKIPPED with no customer response invented', sql(`SELECT state || '|' || COALESCE(response, 'none') FROM reorder_opportunities WHERE phone_key = '${pk(22)}'`), 'SKIPPED|none');
eq('  and reading again does not bring it back', rowOf(22), 'SKIPPED||HISTORY_LINKED');

const nty = await act(b.id, 'NOT_THIS_YEAR');
eq('NOT THIS YEAR on an unsent row skips it for the season', [nty.data.skipped, !!find(await queue(), B)], [true, false]);

console.log('\n== I SENT IT is the only thing that records a send ==');
const sent = await act(a.id, 'SENT');
eq('marking the approved text sent works', sent.data && sent.data.sent, true);
eq('  exactly one send is recorded', sentCount(), s0 + 1);
ok('  with the exact words', sql(`SELECT body_text FROM communication_events WHERE idempotency_key = 'repeat:${a.id}'`).startsWith('Hi Mr. Rrsmith'));
ok('  the recorded words end with the website on its own last line', sql(`SELECT body_text FROM communication_events WHERE idempotency_key = 'repeat:${a.id}'`).endsWith(' You can order anytime on our website:\n\nhighschoolfirewood.com'));
eq('  no discount was used', sql(`SELECT discount_used_cents || '|' || COALESCE(offer_code,'none') FROM reorder_opportunities WHERE id = ${lit(a.id)}`), '0|none');
const again = await act(a.id, 'SENT');
eq('a second tap is not a second send', [again.data.already, sentCount()], [true, s0 + 1]);
ok('  and they leave the queue', !find(await queue(), A));

console.log('\n== cadence: the first follow-up a week later, at a good time ==');
const lf = find(q1, LN('follow'));
await act(lf.id, 'APPROVE');
await act(lf.id, 'SENT');
const s1 = sentCount();
/* The ask was sent on 2033-10-20 (the fixture season), not today. */
sql(`UPDATE reorder_opportunities SET sent_at = '2033-10-20T15:00:00.000Z' WHERE id = ${lit(lf.id)}`);
const msgs = () => Number(sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key IN ('repeat:${lf.id}', 'repeat:${lf.id}:follow-up')`));
ok('5 days later: no follow-up offered', !((await queue('2033-10-25')).follow_ups || []).some((o) => o.id === lf.id));
eq('  and none can be recorded', [(await act(lf.id, 'FOLLOW_UP_SENT', {}, '2033-10-25')).status, sentCount()], [400, s1]);
const q10 = await queue('2033-10-31');
const fu = (q10.follow_ups || []).find((o) => o.id === lf.id);
ok('Monday 10/31 (due since Saturday 10/29), no reply, no order: the follow-up is drafted', !!fu && /^Hi Lee, this is .*High School Firewood\. Just following up/.test(fu.draft), fu);
ok('  it is not a new opportunity and not back in the approval queue', !find(q10, LN('follow')) && rowsFor(36) === 1);
const fs1 = await act(lf.id, 'FOLLOW_UP_SENT', {}, '2033-10-31');
eq('I SENT THE FOLLOW-UP records it', [fs1.data.follow_up_sent, msgs()], [true, 2]);
/* The follow-up was sent on 2033-10-31 (the fixture season). */
sql(`UPDATE communication_events SET occurred_at = '2033-10-31T15:00:00.000Z' WHERE idempotency_key = 'repeat:${lf.id}:follow-up'`);
const fs2 = await act(lf.id, 'FOLLOW_UP_SENT', {}, '2033-11-01');
eq('a second follow-up tap records nothing', [fs2.data.already, msgs()], [true, 2]);
const s3 = await act(lf.id, 'SENT', {}, '2033-11-01');
eq('  nor does another I SENT IT', [s3.data.already, msgs()], [true, 2]);
for (const d of ['2033-11-01', '2033-11-03', '2033-11-07']) {
  const q = await queue(d);
  ok('nothing inside the week, on ' + d, !(q.follow_ups || []).some((o) => o.id === lf.id) && !(q.opportunities || []).some((o) => o.id === lf.id) &&
    !(q.on_hold || []).some((o) => o.id === lf.id));
}
eq('  one opportunity for the phone this season, two messages so far', [rowsFor(36), msgs()], [1, 2]);

console.log('\n== owner 2026-10-31: a follow-up every week until they answer ==');
const allMsgs = () => Number(sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${lf.id}' OR idempotency_key LIKE 'repeat:${lf.id}:%'`));
eq('Monday 11/7, a week after, before the good time: nothing can be recorded', (await act(lf.id, 'FOLLOW_UP_SENT', {}, '2033-11-07')).status, 400);
const q14 = await queue('2033-11-08');
const rm = (q14.follow_ups || []).find((o) => o.id === lf.id);
ok('Tuesday 11/8, no reply, no order: follow-up 2, the friendly reminder words', !!rm && rm.touch === 'FOLLOW_UP' && rm.number === 2 &&
  /^Hi Lee, this is .*High School Firewood\. Just a friendly reminder that it is firewood season and we usually run out, so I wanted to follow up with you\. You can order anytime on our website:\n\nhighschoolfirewood\.com$/.test(rm.draft), rm);
ok('  and it is in today\'s batch', rm && rm.in_batch === true, rm);
const rs1 = await act(lf.id, 'FOLLOW_UP_SENT', {}, '2033-11-08');
eq('I SENT IT records follow-up 2', [rs1.data.follow_up_sent, rs1.data.number, allMsgs()], [true, 2, 3]);
eq('  with its own key and type', sql(`SELECT type FROM communication_events WHERE idempotency_key = 'repeat:${lf.id}:follow-up:2'`), 'REORDER_FOLLOW_UP_SENT');
sql(`UPDATE communication_events SET occurred_at = '2033-11-08T22:00:00.000Z' WHERE idempotency_key = 'repeat:${lf.id}:follow-up:2'`);
const rs2 = await act(lf.id, 'REMINDER_SENT', {}, '2033-11-09');
eq('a second tap the next day (the old REMINDER_SENT too) records nothing', [rs2.data.already, allMsgs()], [true, 3]);
for (const d of ['2033-11-09', '2033-11-14']) {
  const q = await queue(d);
  ok('nothing inside the week, on ' + d, !(q.follow_ups || []).some((o) => o.id === lf.id) && !(q.opportunities || []).some((o) => o.id === lf.id));
}
ok('Tuesday 11/15, still no answer: follow-up 3', (((await queue('2033-11-15')).follow_ups || []).find((o) => o.id === lf.id) || {}).number === 3);
let dup4 = '';
try { sql(`INSERT INTO communication_events (id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
           VALUES ('com_zz4_${stamp}', 'REORDER_FOLLOW_UP_SENT', 'SMS', 'x', 'OPERATOR', 'TEST', 'SENT', '2033-11-16', '2033-11-16', 'repeat:${lf.id}:follow-up:2')`); }
catch (e) { dup4 = String(e.stderr || e.message); }
ok('  the database itself refuses a second row for the same week', /UNIQUE/.test(dup4), dup4);
eq('  one opportunity, three messages so far', [rowsFor(36), allMsgs()], [1, 3]);
let dup = '';
try { sql(`INSERT INTO communication_events (id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
           VALUES ('com_zz3_${stamp}', 'REORDER_FOLLOW_UP_SENT', 'SMS', 'x', 'OPERATOR', 'TEST', 'SENT', '2033-11-02', '2033-11-02', 'repeat:${lf.id}:follow-up')`); }
catch (e) { dup = String(e.stderr || e.message); }
ok('  the database itself refuses a second follow-up row', /UNIQUE/.test(dup), dup);

const lp = find(q1, LN('lapse'));
await act(lp.id, 'APPROVE');
await act(lp.id, 'SENT');
sql(`UPDATE reorder_opportunities SET sent_at = '2033-10-20T15:00:00.000Z' WHERE id = ${lit(lp.id)}`);
ok('16 days later with no follow-up sent: still due (no window closes; owner 2026-10-31)', ((await queue('2033-11-05')).follow_ups || []).some((o) => o.id === lp.id));
await act(lp.id, 'REPLY', { text: 'we are all set for now', answer: 'OTHER' });
ok('a customer who replied is never followed up', !((await queue('2033-10-31')).follow_ups || []).some((o) => o.id === lp.id));

console.log('\n== a reorder after the ask is counted, with the money that arrived ==');
const re = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr-re-' + stamp, customer_name: A,
  phone: phone(1), address: '1 Zrr Way, Cumming', service: 'STACKED', requested_date: '2033-10-25',
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
const mid = (await req('/api/operator/repeat-revenue?view=measurement&as_of=' + AS_OF)).data;
const am = (mid.opportunities || []).find((o) => o.id === a.id);
eq('ordered but not yet delivered or paid: counted as ordered, no revenue yet',
  am && [am.ordered, am.delivered, am.paid, am.reorder_revenue_cents], [true, false, false, 0]);
await req('/api/operator/past-delivery', { body: { order_id: re.data.order_id, delivered_on: '2033-10-25',
  payment_state: 'PAID', payment_method: 'CASH', reason: 'repeat-revenue fixture reorder' } });
const reorderPrice = Number(sql(`SELECT COALESCE(amount_override_cents, amount_due_cents) FROM orders WHERE id = ${lit(re.data.order_id)}`));
const q3 = await queue();
eq('the reorder is attributed to the ask', sql(`SELECT converted_order_id FROM reorder_opportunities WHERE id = ${lit(a.id)}`), re.data.order_id);
eq('  with its revenue', Number(sql(`SELECT converted_revenue_cents FROM reorder_opportunities WHERE id = ${lit(a.id)}`)), reorderPrice);
ok('  and the season numbers show it', q3.metrics.messages_sent >= 1 && q3.metrics.reorders >= 1 && q3.metrics.reorder_revenue_cents >= reorderPrice, q3.metrics);

console.log('\n== measurement: per opportunity, and in aggregate on the GET ==');
const m = (await req('/api/operator/repeat-revenue?view=measurement&as_of=' + AS_OF)).data;
const ma = (m.opportunities || []).find((o) => o.id === a.id);
eq('the asked-and-reordered customer: eligible, approved, sent, ordered, delivered, paid, revenue',
  ma && [!!ma.eligible_at, !!ma.approved_at, !!ma.sent_at, ma.messages_sent, ma.ordered, ma.converted_order_id, ma.delivered, ma.paid, ma.reorder_revenue_cents],
  [true, true, true, 1, true, re.data.order_id, true, true, reorderPrice]);
const mf = (m.opportunities || []).find((o) => o.id === lf.id);
eq('the customer followed up twice: three messages, no reply, no order', mf && [mf.messages_sent, !!mf.follow_up_at, mf.replied, mf.ordered], [3, true, false, false]);
eq('  follow-up 2 (the friendly reminder words) counts as reminded, from its own record',
  mf && mf.reminder_at, sql(`SELECT occurred_at FROM communication_events WHERE idempotency_key = 'repeat:${lf.id}:follow-up:2'`));
const ml = (m.opportunities || []).find((o) => o.id === lp.id);
eq('the customer who replied: replied', ml && [ml.replied, ml.response], [true, 'OTHER']);
const mh = (m.opportunities || []).find((o) => o.id === held.id);
eq('an untouched row: eligible only', mh && [mh.state, !!mh.approved_at, !!mh.sent_at, mh.ordered], ['ELIGIBLE', false, false, false]);
const fun = q3.metrics.funnel;
ok('the GET carries the season funnel: counts and reorder revenue', fun && fun.eligible >= 8 && fun.approved >= 3 && fun.sent >= 3 && fun.followed_up >= 1 && fun.reminded >= 1 &&
  fun.replied >= 1 && fun.ordered >= 1 && fun.delivered >= 1 && fun.paid >= 1 && fun.reorder_revenue_cents >= reorderPrice && fun.skipped >= 1, fun);
eq('  and it agrees with the per-opportunity rows', [m.funnel.eligible, m.funnel.sent, m.funnel.paid, m.funnel.reorder_revenue_cents],
  [m.opportunities.length, m.opportunities.filter((o) => o.sent_at).length, m.opportunities.filter((o) => o.paid).length,
    m.opportunities.reduce((s, o) => s + o.reorder_revenue_cents, 0)]);
const mtext = JSON.stringify(m);
ok('the measurement read carries no name and no phone', !mtext.includes('Rrsmith') && !mtext.includes('Rrlinked') && !mtext.includes(pk(1)) && !mtext.includes('555-01'));

console.log('\n== a request to stop is honored for good ==');
const st = await act(f.id, 'REPLY', { text: 'please stop texting me', answer: 'OTHER' });
eq('"please stop texting me" is recorded as an opt-out', st.data && st.data.opted_out, true);
eq('  in the opt-out log with their words', sql(`SELECT action || '|' || scope || '|' || evidence_text FROM contact_consent_events WHERE phone_key = '${pk(6)}'`),
  'OPT_OUT|ALL_TEXT|please stop texting me');
ok('  and they are not offered again', !find(await queue(), F));
eq('  the opportunity says why', sql(`SELECT state || '|' || suppress_reason FROM reorder_opportunities WHERE id = ${lit(f.id)}`), 'SUPPRESSED|OPTED_OUT');

console.log('\n== STOP by number ==');
const byPhone = await req('/api/operator/repeat-revenue', { body: { phone: phone(7), action: 'STOP' } });
eq('a number can be opted out directly', byPhone.data.opted_out, true);
eq('nothing in this whole suite was sent except three I SENT IT taps, one follow-up and one reminder', sentCount(), s0 + 5);
eq('the evidence tables were only read', sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE import_batch = '${BATCH}' AND updated_at != created_at`), '0');

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
