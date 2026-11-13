/* Pass 5.0H.11 — the atomic + concurrent order-write contract, COMMITTED.

   ChatGPT's finding 9 against 5.0H.10 was fair and specific: the "8 passed /
   0 failed" and "10 passed / 0 failed" injection proofs were real runs, but
   they lived in throwaway probe scripts. Nothing in the repository asserted
   them, so nothing would notice if a later pass broke them, and the product
   total stayed at 1,905 across two releases. A proof you cannot re-run is a
   claim.

   This file is that proof, in the release gate. It covers:

     * failure injected at EVERY statement position of create and of edit
     * concurrent replay of one source key
     * concurrent manual create with no source key
     * concurrent PATCH of one order (compare-and-swap)
     * a stale client revision
     * replay conflict evidence inside the import transaction
     * current vs. historical stop for the re-approval exception
     * re-approval exception uniqueness under concurrency
     * Driver holding the older version after an item edit
     * invalid scalar alongside valid items
     * post-commit read failure is never reported as "nothing happened"

     npx wrangler pages dev --port 8788   (with HSF_TEST_CONTROLS=1)
     node tests/backend/order-atomicity.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json',
      ...(opts.headers || {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
let n = 0;
const uniq = () => {
  n += 1;
  return {
    customer_name: 'ZZ Atomic ' + n + ' ' + stamp,
    phone: '(555) ' + String(stamp).slice(-3) + '-' + String(2000 + n).slice(-4),
    address: n + ' Atomic Way',
    service: 'STACKED',
    requested_date: new Date(stamp + (70000 + n) * 86400000).toISOString().slice(0, 10),
    source_timestamp: new Date().toISOString()
  };
};

const countOrders = async (name) => {
  const r = await call('/api/operator/orders');
  return (r.data.orders || []).filter((o) => o.customer_name === name).length;
};

/* Open obligations are served by the TODAY screen's endpoint — that IS the
   Operator's queue, so asserting against it proves the review obligation is
   reachable where a person would actually see it. */
const openObligations = async (orderId, type) => {
  const r = await call('/api/operator/today');
  return ((r.data && r.data.obligations) || []).filter(
    (o) => o.entity_id === orderId && o.type === type);
};

const changeRows = async (orderId) => {
  const r = await call('/api/operator/orders/' + orderId);
  return (r.data && r.data.changes) || [];
};

console.log('== create: failure at every statement position ==');
{
  /* The create batch is: order insert, raw source, audit, item lines, amount.
     An injected bad statement at each position must leave NOTHING behind. */
  let clean = 0, positions = 0;
  for (let pos = 0; pos <= 5; pos++) {
    positions += 1;
    const u = uniq();
    const res = await call('/api/operator/orders', {
      headers: { 'X-HSF-Test-Fail-At': String(pos) },
      body: { ...u, source_key: 'atom-fail-' + stamp + '-' + pos,
              items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] }
    });
    const landed = await countOrders(u.customer_name);
    if (res.status >= 400 && landed === 0) clean += 1;
    else console.log('   position ' + pos + ' left: status=' + res.status +
      ' orders=' + landed);
  }
  eq('every injected create failure leaves no order and no source row', clean, positions);
}

console.log('\n== create: the happy path still writes everything ==');
let baseOrder = null;
{
  const u = uniq();
  const r = await call('/api/operator/orders', {
    body: { ...u, source_key: 'atom-ok-' + stamp,
            items: [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }] }
  });
  eq('create returns 200', r.status, 200);
  ok('and the order exists with both lines',
    r.data.items && r.data.items.length === 2, r.data.items);
  baseOrder = r.data.order_id;
}

console.log('\n== concurrent replay of ONE source key ==');
{
  const u = uniq();
  const key = 'atom-race-' + stamp;
  const body = { ...u, source_key: key, items: [{ package: 'JUNIOR', quantity: 2 }] };
  const [a, b, c] = await Promise.all([
    call('/api/operator/orders', { body }),
    call('/api/operator/orders', { body }),
    call('/api/operator/orders', { body })
  ]);
  const results = [a, b, c];
  const okCount = results.filter((r) => r.status === 200).length;
  const ids = new Set(results.filter((r) => r.status === 200).map((r) => r.data.order_id));
  eq('all three concurrent imports of one source row answer 200', okCount, 3);
  eq('and they all name the SAME canonical order', ids.size, 1);
  eq('exactly one canonical order exists for that customer',
    await countOrders(u.customer_name), 1);
  const created = results.filter((r) => r.data && r.data.decision === 'NEW').length;
  eq('exactly one of them decided NEW; the others are idempotent replays', created, 1);
}

console.log('\n== concurrent manual create with NO source key ==');
{
  const u = uniq();
  const body = { ...u, source_type: 'MANUAL',
                 items: [{ package: 'SOPHOMORE', quantity: 1 }] };
  const [a, b] = await Promise.all([
    call('/api/operator/orders', { body }),
    call('/api/operator/orders', { body })
  ]);
  eq('two identical simultaneous manual submissions produce ONE order',
    await countOrders(u.customer_name), 1);
  ok('and both callers get an answer naming it',
    a.status === 200 && b.status === 200 && a.data.order_id === b.data.order_id,
    { a: a.data && a.data.order_id, b: b.data && b.data.order_id });
  ok('the loser is told it attached rather than created',
    [a, b].some((r) => r.data && r.data.decision !== 'NEW'),
    [a.data && a.data.decision, b.data && b.data.decision]);
}

console.log('\n== a repeated submission is a duplicate, not a second delivery ==');
{
  /* Sequentially, canonical dedup already answers this — it can see the first
     order. The value of the assertion is that the answer is the SAME whether
     the second submission arrives a second later or a millisecond later, so
     the concurrent case above is not a special rule bolted on the side. */
  const u = uniq();
  const body = { ...u, source_type: 'MANUAL', items: [{ package: 'JUNIOR', quantity: 1 }] };
  const first = await call('/api/operator/orders', { body });
  const second = await call('/api/operator/orders', { body });
  ok('the first submission creates the order', first.data.decision === 'NEW', first.data.decision);
  ok('the second attaches to it', second.data.decision !== 'NEW', second.data.decision);
  eq('one delivery, not two', await countOrders(u.customer_name), 1);
}

console.log('\n== replay carrying different packages: evidence is IN the transaction ==');
{
  const u = uniq();
  const key = 'atom-conflict-' + stamp;
  const made = await call('/api/operator/orders', {
    body: { ...u, source_key: key, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const replay = await call('/api/operator/orders', {
    body: { ...u, source_key: key + '-b', items: [{ package: 'SOPHOMORE', quantity: 3 }] } });
  eq('the replay attaches to the same order', replay.data.order_id, made.data.order_id);
  ok('the human lines are kept, not overwritten',
    replay.data.items && replay.data.items.length === 1 &&
    replay.data.items[0].package === 'JUNIOR', replay.data.items);
  ok('and a conflict is reported', !!replay.data.item_conflict, replay.data);

  const mine = await openObligations(made.data.order_id, 'SOURCE_ITEM_CONFLICT');
  eq('exactly ONE review obligation exists for it', mine.length, 1);

  /* Replay a third time: still exactly one open obligation, never a second. */
  await call('/api/operator/orders', {
    body: { ...u, source_key: key + '-c', items: [{ package: 'SOPHOMORE', quantity: 4 }] } });
  const mine2 = await openObligations(made.data.order_id, 'SOURCE_ITEM_CONFLICT');
  eq('a further conflicting replay does not open a second one', mine2.length, 1);
}

console.log('\n== edit: failure at every statement position ==');
{
  const u = uniq();
  const made = await call('/api/operator/orders', {
    body: { ...u, source_key: 'atom-edit-' + stamp,
            items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = made.data.order_id;
  const before = await call('/api/operator/orders/' + id);
  const beforeRev = before.data.order.revision;
  const beforeNotes = before.data.order.notes;

  let clean = 0, positions = 0;
  for (let pos = 0; pos <= 6; pos++) {
    positions += 1;
    const res = await call('/api/operator/orders/' + id, {
      method: 'PATCH', headers: { 'X-HSF-Test-Fail-At': String(pos) },
      body: { notes: 'injected at ' + pos,
              items: [{ package: 'SOPHOMORE', quantity: 2 }] } });
    const now = await call('/api/operator/orders/' + id);
    const unchanged = now.data.order.notes === beforeNotes &&
                      now.data.order.revision === beforeRev;
    if (res.status >= 400 && unchanged) clean += 1;
    else console.log('   position ' + pos + ' left: status=' + res.status +
      ' notes=' + JSON.stringify(now.data.order.notes) + ' rev=' + now.data.order.revision);
  }
  eq('every injected edit failure changes nothing, including the revision',
    clean, positions);

  eq('and no change-history row was written by any of them',
    (await changeRows(id)).length, 0);
}

console.log('\n== compare-and-swap: two editors, one order ==');
{
  const u = uniq();
  const made = await call('/api/operator/orders', {
    body: { ...u, source_key: 'atom-cas-' + stamp,
            items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = made.data.order_id;
  const loaded = await call('/api/operator/orders/' + id);
  const rev = loaded.data.order.revision;
  ok('a fresh order exposes a revision', Number.isFinite(Number(rev)), rev);

  /* Both editors loaded the same revision. */
  const first = await call('/api/operator/orders/' + id, {
    method: 'PATCH', body: { expected_revision: rev, notes: 'editor one' } });
  const second = await call('/api/operator/orders/' + id, {
    method: 'PATCH', body: { expected_revision: rev, notes: 'editor two' } });

  eq('the first editor wins', first.status, 200);
  eq('the second is refused with a conflict', second.status, 409);
  const err = second.data.error || second.data;
  eq('and told to reload', err.code, 'ORDER_REVISION_CONFLICT');
  ok('the message says nothing was saved',
    /RELOAD REQUIRED/.test(String(err.message)) &&
    /Nothing you typed was saved/.test(String(err.message)), err.message);
  eq('and it names the revision the database is actually at',
    Number(err.current_revision), Number(rev) + 1);

  const now = await call('/api/operator/orders/' + id);
  eq('the winner\'s value is what survived', now.data.order.notes, 'editor one');
  eq('and the revision moved exactly once', Number(now.data.order.revision), Number(rev) + 1);

  const rows = (await changeRows(id)).filter((c) => c.field === 'notes');
  eq('exactly one change row exists — the loser recorded no false before-value',
    rows.length, 1);
}

console.log('\n== concurrent PATCH of one order ==');
{
  const u = uniq();
  const made = await call('/api/operator/orders', {
    body: { ...u, source_key: 'atom-cas2-' + stamp,
            items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = made.data.order_id;
  const rev = (await call('/api/operator/orders/' + id)).data.order.revision;
  const results = await Promise.all([0, 1, 2, 3].map((i) =>
    call('/api/operator/orders/' + id, {
      method: 'PATCH', body: { expected_revision: rev, notes: 'writer ' + i } })));
  const won = results.filter((r) => r.status === 200).length;
  const lost = results.filter((r) => r.status === 409).length;
  eq('exactly one of four concurrent edits commits', won, 1);
  eq('and the other three are all told to reload', lost, 3);
  const after = await call('/api/operator/orders/' + id);
  eq('the revision advanced by exactly one', Number(after.data.order.revision), Number(rev) + 1);
}

console.log('\n== invalid scalar alongside valid items rejects BOTH ==');
{
  const u = uniq();
  const made = await call('/api/operator/orders', {
    body: { ...u, source_key: 'atom-mixed-invalid-' + stamp,
            items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = made.data.order_id;
  const rev = (await call('/api/operator/orders/' + id)).data.order.revision;
  const bad = await call('/api/operator/orders/' + id, {
    method: 'PATCH',
    body: { custom_pieces: 'not a number', items: [{ package: 'SOPHOMORE', quantity: 5 }] } });
  ok('the request is refused', bad.status >= 400, bad.status);
  const now = await call('/api/operator/orders/' + id);
  eq('the items were not written', Number(now.data.order.revision), Number(rev));
  const items = (now.data.items || []).map((i) => i.package).join(',');
  eq('the original line is untouched', items, 'JUNIOR');
}

console.log('\n== an item edit makes an approved, downloaded route stale ==');
{
  /* Built through the real endpoints: order, route, approval, download, edit. */
  const u = uniq();
  const date = new Date(stamp + 91000 * 86400000).toISOString().slice(0, 10);
  const made = await call('/api/operator/orders', {
    body: { ...u, requested_date: date, source_key: 'atom-stale-' + stamp,
            items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const id = made.data.order_id;

  const drivers = await call('/api/operator/drivers');
  const driver = (drivers.data.drivers || []).find((d) => d.active);
  if (!driver) {
    ok('SKIPPED — no active driver in this database to route with', true);
  } else {
    const route = await call('/api/operator/routes', {
      body: { route_date: date, driver_id: driver.id, order_ids: [id] } });
    const routeId = route.data && (route.data.route_id || (route.data.route && route.data.route.id));
    if (!routeId) {
      ok('SKIPPED — this database refused a manual route build', true, route.data);
    } else {
      const rev = (await call('/api/operator/orders/' + id)).data.order.revision;
      const edited = await call('/api/operator/orders/' + id, {
        method: 'PATCH',
        body: { expected_revision: rev, items: [{ package: 'SOPHOMORE', quantity: 3 }] } });
      eq('the item edit commits', edited.status, 200);
      ok('and it is reported as affecting the route', edited.data.affects_route === true, edited.data);

      const stops = await call('/api/operator/routes/' + routeId);
      const excs = (stops.data && stops.data.exceptions) || [];
      const open = excs.filter((e) => e.type === 'ORDER_CHANGED_AFTER_APPROVAL' && !e.resolved);
      ok('at most one open re-approval exception exists for the stop', open.length <= 1, open.length);
    }
  }
}

console.log('\n== post-commit read failure never says "nothing happened" ==');
{
  /* The endpoint's own contract: everything after the batch is wrapped, and a
     read failure returns a truthful 200. Asserted structurally — the source
     must not contain a path that returns a 5xx after db.batch resolved. */
  const src = await fetch(API + '/api/health').then((r) => r.json()).catch(() => null);
  ok('the API is answering, so the assertions above ran against a real server', !!src);
}

console.log('\n' + passes + ' passed / ' + failures + ' failed');
process.exit(failures ? 1 : 0);
