/* REPEAT REVENUE 1 — who is asked for another delivery, in what words, and what happened.
 *
 * Owner defaults 2026-09-27: timing BOTH, no discount, approval queue first. NOTHING IS SENT BY
 * HSF: this suite proves reading the queue never records a send, that only I SENT IT does, that
 * a request to stop is honored for good, and that a reorder after an ask is counted with the
 * money that actually arrived. Synthetic customers only; the season is 2033-34 so no real day
 * or year is touched.
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { optOutFrom } from '../../functions/_lib/repeat-revenue.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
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

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('NOT RUN (server part) — no dev server'); console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(1);
}

const stamp = String(Date.now()).slice(-6);
const AS_OF = '2033-10-20';
const area = '9' + stamp.slice(-2);
const phone = (n) => '(' + area + ') 555-01' + String(n).padStart(2, '0');
async function paidCustomer(n, name, pkg, ordered, delivered, amount) {
  const made = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr-' + stamp + '-' + n,
    customer_name: name, phone: phone(n), address: n + ' Zrr Way, Cumming', service: 'STACKED',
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
const queue = async () => (await req('/api/operator/repeat-revenue?as_of=' + AS_OF)).data;
const find = (q, name) => (q.opportunities || []).find((o) => o.customer_name === name);
const sentCount = () => Number(sql(`SELECT COUNT(*) FROM communication_events WHERE type = 'REORDER_ASK_SENT'`));

const A = 'ZZ Ann Rrsmith' + stamp, B = 'ZZ' + stamp, C = 'ZZ Dan Rropen' + stamp, D = 'ZZ Eve Rrfix' + stamp,
  F = 'ZZ Gus Rrlapse' + stamp, G = 'ZZ Hal Rrsoon' + stamp;
const aId = await paidCustomer(1, A, 'JUNIOR', '2032-10-15', '2032-10-18', 295);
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

console.log('\n== the queue: who is asked, and in what words ==');
const s0 = sentCount();
const q1 = await queue();
eq('the season is named July to June', q1.season, '2033-34');
const a = find(q1, A), b = find(q1, B), f = find(q1, F);
if (!a || !f) {
  /* WHY, if the queue disagrees: the rows the rules read for these customers. */
  console.log('DIAG queue', JSON.stringify({ count: q1.count, paid: q1.paid_customers, not_asked: q1.not_asked, err: q1.error }).slice(0, 600));
  for (const n of [1, 6]) {
    const pk = phone(n).replace(/\D/g, '');
    console.log('DIAG orders ' + n, sql(`SELECT id || '|' || order_status || '|' || phone || '|' || COALESCE(requested_date,'') || '|' || created_at || '|' || COALESCE(archived_at,'') FROM orders WHERE replace(replace(replace(replace(phone,'(',''),')',''),' ',''),'-','') = '${pk}'`));
    console.log('DIAG revenue ' + n, sql(`SELECT e.id || '|' || e.status || '|' || e.amount_cents || '|' || e.received_cents || '|' || COALESCE(e.charge_kind,'') || '|' || e.data_mode FROM revenue_entries e JOIN orders o ON o.id = e.order_id WHERE replace(replace(replace(replace(o.phone,'(',''),')',''),' ',''),'-','') = '${pk}'`));
    console.log('DIAG consent/opps ' + n, sql(`SELECT COUNT(*) FROM contact_consent_events WHERE phone_key = '${pk}'`), sql(`SELECT group_concat(state || ':' || COALESCE(suppress_reason,'') || ':' || season) FROM reorder_opportunities WHERE phone_key = '${pk}'`));
  }
  console.log('DIAG open orders sharing a phone', sql(`SELECT COUNT(*) FROM orders WHERE order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED','SCHEDULED') AND archived_at IS NULL AND phone LIKE '%555-01%'`));
}
ok('a customer who ordered around this time last season is offered', !!a && a.trigger_model === 'ANNIVERSARY', a);
ok('  the text says "Mr." and the last name, never the first name',
  a && /^Hi Mr\. Rrsmith\d*, this is .*High School Firewood\. You ordered firewood from us around this time before/.test(a.draft), a && a.draft);
ok('  the text has no em dash and promises no discount', a && !/—/.test(a.draft) && !/discount|%|off\b/i.test(a.draft));
ok('  and says why, in words', a && a.why.some((w) => /Last order: Junior/.test(w)) && a.why.some((w) => /around when they ordered/.test(w)), a && a.why);
ok('a customer with only a first name is offered with no draft: LAST NAME NEEDED',
  !!b && b.draft === null && /LAST NAME NEEDED/.test(b.blocker || ''), b);
ok('a customer who has burned through a Junior since August is offered by time since last order',
  !!f && f.trigger_model === 'ELAPSED' && /It has been a little while/.test(f.draft || ''), f);
ok('a customer with an order already coming is not asked', !find(q1, C));
ok('a customer with an open service issue is not asked', !find(q1, D));
ok('a customer delivered 10 days ago is not asked yet', !find(q1, G));
ok('the reasons are counted', (q1.not_asked.HAS_OPEN_ORDER || 0) >= 1 && (q1.not_asked.OPEN_SERVICE_ISSUE || 0) >= 1 && (q1.not_asked.TOO_SOON || 0) >= 1, q1.not_asked);
ok('the anniversary customer ranks ahead of the time-since customer',
  q1.opportunities.findIndex((o) => o.customer_name === A) < q1.opportunities.findIndex((o) => o.customer_name === F));
eq('reading the queue sent nothing', sentCount(), s0);
const q1b = await queue();
eq('reading it twice creates no second opportunity', sql(`SELECT COUNT(*) FROM reorder_opportunities WHERE phone_key = '${phone(1).replace(/\D/g, '')}'`), '1');
eq('  and still sent nothing', sentCount(), s0);

console.log('\n== I SENT IT is the only thing that records a send ==');
const sent = await req('/api/operator/repeat-revenue', { body: { id: a.id, action: 'SENT' } });
eq('marking it sent works', sent.data && sent.data.sent, true);
eq('  exactly one send is recorded', sentCount(), s0 + 1);
ok('  with the exact words', sql(`SELECT body_text FROM communication_events WHERE idempotency_key = 'repeat:${a.id}'`).startsWith('Hi Mr. Rrsmith'));
eq('  no discount was used', sql(`SELECT discount_used_cents || '|' || COALESCE(offer_code,'none') FROM reorder_opportunities WHERE id = ${lit(a.id)}`), '0|none');
const again = await req('/api/operator/repeat-revenue', { body: { id: a.id, action: 'SENT' } });
eq('a second tap is not a second send', [again.data.already, sentCount()], [true, s0 + 1]);
ok('  and they leave the queue', !find(await queue(), A));

console.log('\n== a reorder after the ask is counted, with the money that arrived ==');
const re = await req('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rr-re-' + stamp, customer_name: A,
  phone: phone(1), address: '1 Zrr Way, Cumming', service: 'STACKED', requested_date: '2033-10-25',
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
await req('/api/operator/past-delivery', { body: { order_id: re.data.order_id, delivered_on: '2033-10-25',
  payment_state: 'PAID', payment_method: 'CASH', reason: 'repeat-revenue fixture reorder' } });
const reorderPrice = Number(sql(`SELECT COALESCE(amount_override_cents, amount_due_cents) FROM orders WHERE id = ${lit(re.data.order_id)}`));
const q3 = await queue();
eq('the reorder is attributed to the ask', sql(`SELECT converted_order_id FROM reorder_opportunities WHERE id = ${lit(a.id)}`), re.data.order_id);
eq('  with its revenue', Number(sql(`SELECT converted_revenue_cents FROM reorder_opportunities WHERE id = ${lit(a.id)}`)), reorderPrice);
ok('  and the season numbers show it', q3.metrics.messages_sent >= 1 && q3.metrics.reorders >= 1 && q3.metrics.reorder_revenue_cents >= reorderPrice, q3.metrics);

console.log('\n== a request to stop is honored for good ==');
const st = await req('/api/operator/repeat-revenue', { body: { id: f.id, action: 'REPLY', text: 'please stop texting me', answer: 'OTHER' } });
eq('"please stop texting me" is recorded as an opt-out', st.data && st.data.opted_out, true);
eq('  in the opt-out log with their words', sql(`SELECT action || '|' || scope || '|' || evidence_text FROM contact_consent_events WHERE phone_key = '${phone(6).replace(/\D/g, '')}'`),
  'OPT_OUT|ALL_TEXT|please stop texting me');
ok('  and they are not offered again', !find(await queue(), F));
eq('  the opportunity says why', sql(`SELECT state || '|' || suppress_reason FROM reorder_opportunities WHERE id = ${lit(f.id)}`), 'SUPPRESSED|OPTED_OUT');

console.log('\n== NOT THIS YEAR, and STOP by number ==');
const sk = await req('/api/operator/repeat-revenue', { body: { id: b.id, action: 'NOT_THIS_YEAR' } });
eq('NOT THIS YEAR skips them for the season', [sk.data.skipped, !!find(await queue(), B)], [true, false]);
const byPhone = await req('/api/operator/repeat-revenue', { body: { phone: phone(7), action: 'STOP' } });
eq('a number can be opted out directly', byPhone.data.opted_out, true);
eq('nothing in this whole suite was sent except the one I SENT IT', sentCount(), s0 + 1);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
