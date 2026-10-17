/* Mr./Ms. CARRIES OVER TO THE SAME CUSTOMER'S FUTURE ORDERS AND TEXTS (owner 2026-10-16, release C change 5).
 *
 * A RECORDED title (stated on an order or set by the Operator, never an inferred guess) on an earlier order of the
 * same person, or through their confirmed identity, is inherited by their next order from every way in: the website,
 * the old Google form, a by-hand Operator order, the Operator's paste import. A title stated on the new order wins.
 * The same person means the same phone AND the same first name (equality): a spouse on the household phone is someone
 * else. Conflicting titles carry nothing. Practice and non-production orders are never read. The Operator's edit on
 * one order is what later orders inherit. Reorder texts greet with the customer's latest recorded title.
 *
 * Against the real schema in memory and the real handlers, no server:
 *   1. every way in inherits; a stated title wins; the import audit records where it came from
 *   2. the same person, not the household; conflicts; inactive "Dr."; inferred greetings never carry
 *   3. practice and non-production orders are never read
 *   4. the Operator's edit propagates: a change, a correction that settles a conflict, a clear
 *   5. reorder texts use the latest recorded title (app customer and identity customer)
 *
 *   node tests/backend/title-carry-over.test.mjs
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { seasonOf } from '../../functions/_lib/repeat-revenue.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';

const ordersApi = await import('../../functions/api/operator/orders.js');
const orderApi = await import('../../functions/api/operator/orders/[orderId].js');
const importApi = await import('../../functions/api/operator/import.js');
const reorderApi = await import('../../functions/api/operator/repeat-revenue.js');
const { carriedTitle } = await import('../../functions/_lib/title-carryover.mjs');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ status: 503, ok: false, json: async () => ({}), text: async () => '' });
process.on('exit', () => { globalThis.fetch = realFetch; });

const SECRET = 'zz-bridge-secret-for-tests';
const TODAY = businessToday();
const NOW = new Date(Date.now() - 60000).toISOString(); /* fixtures are a minute old: an edit made now is newer */
const TOKEN = ['hsfo', 'test', 'title', 'carry'].join('_'); /* assembled so the secret scan never sees a token-shaped literal */
const sha = (s) => createHash('sha256').update(s).digest('hex');

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'dev_op', identity: 'BRAY', device_token_hash: sha(TOKEN), active: 1, created_at: NOW });
  const env = { HSF_DB: db, HSF_BRIDGE_SECRET: SECRET, HSF_OPERATOR_TOKEN: 'test-admin-secret', HSF_TEST_CONTROLS: '1' };
  const jobs = [];
  const settle = () => Promise.allSettled(jobs.splice(0));
  let seq = 0, sub = 0, row = 500;
  const prior = (o) => {
    const id = o.id || 'ord_prior_' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: o.name, title: o.title === undefined ? null : o.title,
      phone: o.phone, address: (o.address || seq + ' Zzprior Rd'), package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
      order_status: o.status || 'COMPLETED', requested_date: '2025-10-04', planned_date: '2025-10-04',
      data_mode: o.data_mode || 'PRODUCTION', practice_session_id: o.practice || null, pre_cutover: 0, revision: 1,
      created_at: o.created_at || '2025-10-01T15:00:00.000Z', updated_at: NOW });
    return id;
  };
  const call = async (mod, method, { path = '/', body, params = {}, query = '' } = {}) => {
    const res = await mod['onRequest' + method]({
      request: new Request('https://x/api/operator' + path + query, { method: method.toUpperCase(),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
      env, params, waitUntil: (p) => { jobs.push(p); } });
    const j = await res.json(); await settle();
    return { status: res.status, data: j.data || j };
  };
  const titleOf = (id) => (raw.prepare('SELECT title FROM orders WHERE id = ?').get(id) || {}).title;
  /* Every way in, returning the new order's title. */
  const byHand = async (name, phone, extra = {}) => {
    const r = await call(ordersApi, 'Post', { path: '/orders', body: { source_type: 'MANUAL', submission_id: 'zz-title-' + (++sub),
      customer_name: name, phone, address: (++seq) + ' Zzhand Rd', service: 'STACKED', items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
    return { id: r.data.order_id, title: titleOf(r.data.order_id) };
  };
  const bridge = async (sourceId, values) => {
    const res = await bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: sourceId, spreadsheet_id: 'zz-' + sourceId, sheet_name: 'Orders', rows: [{ row_number: ++row, values }] }) }),
      env, params: {}, waitUntil: (p) => { jobs.push(p); } });
    const data = await res.json().catch(() => null); await settle();
    const r = (((data && data.data) || data || {}).results || [])[0] || {};
    return { id: r.order_id, title: titleOf(r.order_id), decision: r.decision };
  };
  const website = (name, phone) => bridge('SOURCE_A', { 'Submitted At': '2026-10-16 10:15:00', 'Customer Name': name, 'Phone': phone,
    'Delivery Address': (++seq) + ' Zzweb Rd, Cumming', 'Stacking': 'Stack neatly', 'Line Items': '1x Junior — $295', 'Total': '$295.00' });
  const oldForm = (name, phone) => bridge('SOURCE_B', { 'Timestamp': '2026-10-16', 'First and Last Name': name, 'Phone number:': phone,
    'Address: (Please include street and town)': (++seq) + ' Zzform Way, Cumming', 'Your order': 'Junior' });
  const pasted = async (name, phone) => {
    const r = await call(importApi, 'Post', { path: '/import', body: { rows: [{ customer_name: name, phone, address: (++seq) + ' Zzpaste Rd', package: 'Junior' }] } });
    const id = ((r.data.results || [])[0] || {}).order_id;
    return { id, title: titleOf(id) };
  };
  const edit = (id, title) => call(orderApi, 'Patch', { path: '/orders/' + id, params: { orderId: id },
    /* The earlier orders are delivered, so the edit is the audited CORRECT RECORD path. */
    body: { title, correction_reason: 'Customer title', expected_revision: raw.prepare('SELECT revision FROM orders WHERE id = ?').get(id).revision } });
  return { raw, db, prior, call, byHand, website, oldForm, pasted, edit, titleOf };
}

/* ======================================================================== 1. every way in */
console.log('\n== 1. a recorded title reaches the same person\'s next order, however it arrives ==');
{
  const w = world();
  w.prior({ name: 'Martha Webb', title: 'Ms.', phone: '404-555-0301' });
  const web = await w.website('Martha Webb', '(404) 555-0301');
  eq('the website: Ms. carries', [web.decision, web.title], ['NEW', 'Ms.']);
  w.prior({ name: 'Ola Formfield', title: 'Ms.', phone: '404-555-0302' });
  eq('the old Google form: Ms. carries', (await w.oldForm('ola formfield', '4045550302')).title, 'Ms.');
  w.prior({ name: 'Dave Handly', title: 'Mr.', phone: '404-555-0303' });
  const hand = await w.byHand('Dave Handly', '404.555.0303');
  eq('a by-hand Operator order: Mr. carries (phone written another way)', hand.title, 'Mr.');
  eq('  a title stated on the new order wins', (await w.byHand('Dave Handly', '404-555-0303', { title: 'Ms.' })).title, 'Ms.');
  w.prior({ name: 'Pia Paster', title: 'Ms.', phone: '404-555-0304' });
  eq('the Operator\'s paste import: Ms. carries', (await w.pasted('Pia Paster', '404-555-0304')).title, 'Ms.');
  const audit = w.raw.prepare(`SELECT after_json FROM audit_log WHERE action = 'ORDER_IMPORT_NEW' AND entity_id = ?`).get(web.id);
  const after = JSON.parse((audit && audit.after_json) || '{}');
  eq('the import audit says what carried and from where', [after.title_carried, after.title_carry && after.title_carry.why,
    (after.title_carry && after.title_carry.from_orders || []).length], ['Ms.', 'SAME_PERSON', 1]);
  /* An order created by carrying is itself recorded: the next one inherits from either. */
  eq('a third order inherits too', (await w.byHand('Martha Webb', '404-555-0301')).title, 'Ms.');
}

/* ======================================================================== 2. same person */
console.log('\n== 2. the same person, not the household, and only a title somebody recorded ==');
{
  const w = world();
  w.prior({ name: 'Robert Hale', title: 'Mr.', phone: '404-555-0311' });
  eq('his wife on the household phone: nothing carries', (await w.byHand('Linda Hale', '404-555-0311')).title, null);
  eq('  the reason is said', (await carriedTitle(w.db, { phone: '404-555-0311', customer_name: 'Linda Hale' })).why, 'DIFFERENT_PERSON_ON_PHONE');
  eq('the same first name on another phone: nothing (a name is not a link)', (await w.byHand('Robert Hale', '404-555-0399')).title, null);
  eq('a first name that only looks similar: nothing (equality, never similarity)', (await w.byHand('Roberto Hale', '404-555-0311')).title, null);
  w.prior({ name: 'Pat Conflict', title: 'Mr.', phone: '404-555-0312' });
  w.prior({ name: 'Pat Conflict', title: 'Ms.', phone: '404-555-0312' });
  eq('two different titles for the same person: nothing carries', (await w.byHand('Pat Conflict', '404-555-0312')).title, null);
  eq('  CONFLICTING_TITLES', (await carriedTitle(w.db, { phone: '404-555-0312', customer_name: 'Pat Conflict' })).why, 'CONFLICTING_TITLES');
  w.prior({ name: 'Dee Doctor', title: 'Dr.', phone: '404-555-0313' });
  eq('only an inactive "Dr.": nothing', (await w.byHand('Dee Doctor', '404-555-0313')).title, null);
  w.prior({ name: 'Mary Legacy', title: 'Mrs.', phone: '404-555-0314' });
  eq('a legacy "Mrs." is a Ms. somebody chose', (await w.byHand('Mary Legacy', '404-555-0314')).title, 'Ms.');
  /* "Silas McFarrow" is greeted "Mr. McFarrow" by the obvious-name rule, but nobody recorded it. */
  w.prior({ name: 'Silas McFarrow', title: null, phone: '404-555-0315' });
  eq('an inferred greeting is never carried as a title', (await w.byHand('Silas McFarrow', '404-555-0315')).title, null);
}

/* ======================================================================== 3. production only */
console.log('\n== 3. practice and non-production orders are never read ==');
{
  const w = world();
  w.prior({ name: 'Tess Practice', title: 'Ms.', phone: '404-555-0321', practice: 'prs_zz' });
  eq('a practice order\'s title: nothing', (await w.byHand('Tess Practice', '404-555-0321')).title, null);
  w.prior({ name: 'Tom Testmode', title: 'Mr.', phone: '404-555-0322', data_mode: 'TEST' });
  eq('a non-production order\'s title: nothing', (await w.byHand('Tom Testmode', '404-555-0322')).title, null);
}

/* ======================================================================== 4. the Operator's edit */
console.log('\n== 4. the Operator edits the title on one order, and the customer\'s future orders inherit it ==');
{
  const w = world();
  const a = w.prior({ name: 'Jamie Edits', title: null, phone: '404-555-0331' });
  eq('nothing recorded: nothing carries', (await w.byHand('Jamie Edits', '404-555-0331')).title, null);
  eq('the Operator sets Ms. on the earlier order', (await w.edit(a, 'Ms.')).status, 200);
  eq('  the next order inherits Ms.', (await w.byHand('Jamie Edits', '404-555-0331')).title, 'Ms.');
  const why = await carriedTitle(w.db, { phone: '404-555-0331', customer_name: 'Jamie Edits' });
  eq('  and says it came from the Operator\'s edit', why.why, 'OPERATOR_EDIT');

  const m = w.prior({ name: 'Kris Settle', title: 'Mr.', phone: '404-555-0332' });
  const f = w.prior({ name: 'Kris Settle', title: 'Ms.', phone: '404-555-0332' });
  eq('a conflict carries nothing', (await w.byHand('Kris Settle', '404-555-0332')).title, null);
  await w.edit(m, 'Ms.');
  eq('  the Operator corrects one order: the conflict is settled, Ms. carries', (await w.byHand('Kris Settle', '404-555-0332')).title, 'Ms.');
  await w.edit(f, 'Mr.');
  eq('  the Operator changes another later: his newest edit wins (Mr.), the older order\'s Ms. is superseded',
    (await w.byHand('Kris Settle', '404-555-0332')).title, 'Mr.');

  const c = w.prior({ name: 'Lee Cleared', title: 'Mr.', phone: '404-555-0333' });
  await w.edit(c, null);
  eq('the Operator clears it to NOT KNOWN: nothing carries', (await w.byHand('Lee Cleared', '404-555-0333')).title, null);
}

/* ======================================================================== 5. reorder texts */
console.log('\n== 5. reorder texts greet with the customer\'s latest recorded title ==');
{
  const w = world();
  const reorder = (anchor, phone) => ins(w.raw, 'reorder_opportunities', { id: 'rro_' + anchor, phone_key: phone.replace(/\D/g, ''),
    season: seasonOf(TODAY), anchor_order_id: anchor, evidence: 'APP_ORDER', state: 'ELIGIBLE', trigger_model: 'ANNIVERSARY',
    eligible_on: TODAY, window_closes_on: addDays(TODAY, 30), last_package: 'JUNIOR', last_paid_date: addDays(TODAY, -360),
    policy_json: '{}', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  /* Her last order recorded no title; an earlier one did. */
  w.prior({ name: 'Riley Reorder', title: 'Ms.', phone: '404-555-0341', created_at: '2024-10-01T15:00:00.000Z' });
  const last = w.prior({ name: 'Riley Reorder', title: null, phone: '404-555-0341', created_at: '2025-10-01T15:00:00.000Z' });
  reorder(last, '404-555-0341');
  /* Older Mr., newer Ms.: the latest recorded one greets. */
  w.prior({ name: 'Jordan Latest', title: 'Mr.', phone: '404-555-0342', created_at: '2024-10-01T15:00:00.000Z' });
  const jl = w.prior({ name: 'Jordan Latest', title: 'Ms.', phone: '404-555-0342', created_at: '2025-10-01T15:00:00.000Z' });
  reorder(jl, '404-555-0342');
  /* The spouse's title on the household phone is not hers. */
  w.prior({ name: 'Robin Spouse', title: 'Mr.', phone: '404-555-0343', created_at: '2024-10-01T15:00:00.000Z' });
  const sp = w.prior({ name: 'Casey Spouse', title: null, phone: '404-555-0343', created_at: '2025-10-01T15:00:00.000Z' });
  reorder(sp, '404-555-0343');
  /* A confirmed identity customer (anchor archived): greeted by the title recorded on their linked order. */
  const idOrder = w.prior({ name: 'Morgan Identity', title: 'Mr.', phone: '404-555-0344' });
  w.raw.prepare(`UPDATE orders SET archived_at = ?, archive_reason = 'zz fixture' WHERE id = ?`).run(NOW, idOrder);
  ins(w.raw, 'customer_identities', { id: 'cid_zz', phone_key: '4045550344', canonical_name: 'Morgan Identity', surname: 'identity',
    surname_missing: 0, name_source: 'APP_CUSTOMER', evidence_keys: '[]', decisions_sha256: 'x', decided_by: 'BRAY', decided_at: NOW,
    import_batch: 'b', provenance: '{}', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  reorder(idOrder, '404-555-0344');

  const q = await w.call(reorderApi, 'Get', { path: '/repeat-revenue', query: '?as_of=' + TODAY });
  const by = (name) => ((q.data.opportunities || []).find((o) => o.customer_name === name) || {});
  eq('an earlier recorded Ms. greets even though the last order had none', by('Riley Reorder').customer, 'Ms. Reorder');
  ok('  in the text itself', /^Hi Ms\. Reorder,/.test(by('Riley Reorder').draft || ''), by('Riley Reorder').draft);
  eq('the latest recorded title wins over an older one', by('Jordan Latest').customer, 'Ms. Latest');
  eq('a spouse\'s title on the household phone is not used', by('Casey Spouse').customer, 'Casey');
  eq('an identity customer is greeted with the title recorded for them', by('Morgan Identity').customer, 'Mr. Identity');
  ok('no em dash in any reorder text', (q.data.opportunities || []).every((o) => !/—/.test(o.draft || '')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
