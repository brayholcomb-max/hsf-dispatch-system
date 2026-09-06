/* WHEN THE PHONE CANNOT KEEP A PROMISE (5.0H.62, Phase 1).
 *
 * WHAT 5.0H.61 FIXED AND WHAT IT LEFT. That pass moved DELIVERED and PAYMENT
 * out of the single final tap and recorded them the moment they became true.
 * That was the right fix for the last-tap problem. The order of operations left
 * a smaller and nastier one behind:
 *
 *     1. set flow.deliveredRecordedAt
 *     2. saveShift()
 *     3. sharedMirror('DELIVERED', ...)   <- and this swallowed every failure
 *
 * `localStorage.setItem` throws on quota and in private-mode-like states. The
 * queue's own `save()` let that throw escape into a caller that caught it and
 * carried on. So a phone that could not write produced a stop whose flag said
 * the delivery was recorded, whose idempotency guard would then never try
 * again, and for which no replayable event existed anywhere.
 *
 * That is worse than the bug it replaced. The old failure lost the day and
 * nobody was told it had been saved. This one tells the driver he is finished.
 *
 * THE INVARIANT THIS SUITE EXISTS TO PIN:
 *
 *   WHEN THE UI SAYS A BUSINESS FACT IS RECORDED, AT LEAST ONE DURABLE LOCAL
 *   REPRESENTATION EXISTS FROM WHICH THAT EXACT FACT CAN BE REBUILT AFTER A
 *   FORCE-QUIT AND COLD REOPEN.
 *
 * The queue is tested directly here, with injected storage, because that is
 * where durability is actually decided. The app-level half — that the milestone
 * flag is only set after a verified write — is proved in the browser suite
 * `tests/browser/delivery-milestones.browser.mjs`.
 */

import { createEventQueue } from '../../event-queue.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A localStorage stand-in that can be broken in the specific ways a real phone
   breaks: throwing on write, silently not writing, and returning nonsense. */
function fakeStorage(opts = {}) {
  const map = new Map();
  return {
    _map: map,
    getItem(k) {
      if (opts.throwOnRead) throw new Error('SecurityError: storage is not available');
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (opts.throwOnWrite) throw new Error('QuotaExceededError');
      if (opts.silentlyDrop) return;                 // the nastier failure: no error, no write
      map.set(k, String(v));
    },
    removeItem(k) { map.delete(k); }
  };
}

const EV = (type, id) => ({
  route_stop_id: 'srv_stop_1', event_type: type, event_id: id,
  payload: { pieces: 70 }, client_created_at: '2026-09-05T14:20:00Z'
});

console.log('\n== a healthy phone records and reports it ==');
{
  const q = createEventQueue({ storage: fakeStorage(), deviceToken: 't' });
  const r = q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  eq('the write is reported durable', r.durable, true);
  eq('  and the event is in the queue', q.pending().length, 1);
  eq('  with the id it was given', q.pending()[0].event_id, 'ms-DELIVERED-srv_stop_1');
}

console.log('\n== a write that throws is reported, never assumed ==');
{
  const q = createEventQueue({ storage: fakeStorage({ throwOnWrite: true }), deviceToken: 't' });
  const r = q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  eq('the write is reported NOT durable', r.durable, false);
  ok('  and it did not throw into the caller', true);
  eq('  nothing is in the queue', q.pending().length, 0);
}

console.log('\n== a write that silently does nothing is caught by reading it back ==');
{
  /* THE FAILURE THAT WOULD HAVE SLIPPED THROUGH a try/catch. Some storage
     implementations accept a write and keep nothing. Only a read-back finds
     it, which is why `save()` verifies rather than trusting `setItem`. */
  const q = createEventQueue({ storage: fakeStorage({ silentlyDrop: true }), deviceToken: 't' });
  const r = q.enqueue(EV('PAYMENT', 'ms-PAYMENT-srv_stop_1'));
  eq('a silent no-op write is reported NOT durable', r.durable, false);
  eq('  and the queue really is empty', q.pending().length, 0);
}

console.log('\n== storage that cannot even be read ==');
{
  const q = createEventQueue({ storage: fakeStorage({ throwOnRead: true }), deviceToken: 't' });
  const p = q.pending();
  eq('reading an unreadable queue yields nothing rather than throwing', p.length, 0);
  const c = q.takeCorruption();
  ok('and the phone knows it could not read', !!c && c.kind === 'UNREADABLE', c);
}

console.log('\n== a corrupt queue is quarantined, never silently emptied ==');
{
  const st = fakeStorage();
  st.setItem('hsfEventQueue_v1', '{"pending":[{"event_id":"half-writ');   // truncated
  const q = createEventQueue({ storage: st, deviceToken: 't' });

  eq('a queue that cannot be parsed reads as empty', q.pending().length, 0);

  const c = q.takeCorruption();
  ok('but the phone knows it was damaged', !!c && c.kind === 'CORRUPT', c);
  ok('  and says how much there was', !!c && c.bytes > 0, c);
  eq('  and it is reported exactly once', q.takeCorruption(), null);

  /* THE HALF THAT MATTERS. The old code returned an empty queue and the very
     next save wrote over the raw bytes, so whatever unsent deliveries and
     payments were in there were gone with no way to find out what they had
     been. */
  const raw = q.corruptRaw();
  ok('the damaged bytes are kept for diagnosis', !!raw && /half-writ/.test(raw), raw);

  q.enqueue(EV('DELIVERED', 'after-corruption'));
  ok('  and a later write does not destroy them',
     /half-writ/.test(q.corruptRaw() || ''), q.corruptRaw());
  eq('  while the queue works normally again', q.pending().length, 1);
}

console.log('\n== a queue of the wrong shape is corruption too ==');
{
  const st = fakeStorage();
  st.setItem('hsfEventQueue_v1', '{"something":"else"}');
  const q = createEventQueue({ storage: st, deviceToken: 't' });
  eq('valid JSON that is not a queue reads as empty', q.pending().length, 0);
  const c = q.takeCorruption();
  ok('  and is reported as corruption', !!c && c.kind === 'CORRUPT', c);
  ok('  with the bytes kept', /something/.test(q.corruptRaw() || ''));
}

console.log('\n== the same event twice is one event ==');
{
  const q = createEventQueue({ storage: fakeStorage(), deviceToken: 't' });
  const a = q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  const b = q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  eq('the first is durable', a.durable, true);
  eq('  the second is also reported durable', b.durable, true);
  eq('  and there is still only one copy', q.pending().length, 1);
}

console.log('\n== the structural probe proves persistence without inventing a fact ==');
{
  const good = createEventQueue({ storage: fakeStorage(), deviceToken: 't' });
  eq('a healthy phone passes the probe', good.probe(), true);
  eq('  and the probe left nothing behind', good.pending().length, 0);

  const bad = createEventQueue({ storage: fakeStorage({ throwOnWrite: true }), deviceToken: 't' });
  eq('a phone that cannot write fails the probe', bad.probe(), false);

  const quiet = createEventQueue({ storage: fakeStorage({ silentlyDrop: true }), deviceToken: 't' });
  eq('and so does one that only pretends to write', quiet.probe(), false);
}

console.log('\n== force-quit after the event is durable, before it is sent ==');
{
  /* A force-quit is simply a new queue object over the same storage. */
  const st = fakeStorage();
  const before = createEventQueue({ storage: st, deviceToken: 't' });
  before.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  before.enqueue(EV('PAYMENT', 'ms-PAYMENT-srv_stop_1'));

  const after = createEventQueue({ storage: st, deviceToken: 't' });
  const types = after.pending().map((e) => e.event_type);
  eq('both milestones survive a cold reopen', types.length, 2);
  ok('  the delivery', types.indexOf('DELIVERED') !== -1, types);
  ok('  and the payment', types.indexOf('PAYMENT') !== -1, types);
}

console.log('\n== force-quit after the server accepts, before the ack is written ==');
{
  /* The server has recorded the event; this phone does not yet know. On the
     next flush it sends again, the server dedupes, and nothing doubles. */
  const st = fakeStorage();
  let seen = 0;
  const q = createEventQueue({
    storage: st, deviceToken: 't', baseUrl: '',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      seen += body.events.length;
      return { ok: true, status: 200, json: async () => ({ ok: true,
        results: body.events.map((e) => ({ event_id: e.event_id, ok: true,
          code: seen > body.events.length ? 'DUPLICATE_IGNORED' : 'RECORDED' })) }) };
    }
  });
  q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  const first = await q.flush();
  eq('the first send is accepted', first.sent, 1);
  eq('  and the queue empties', q.pending().length, 0);
  ok('  the id is remembered as acknowledged',
     q.acked().indexOf('ms-DELIVERED-srv_stop_1') !== -1, q.acked());

  /* THE REPAIR LOOP THIS PREVENTS. Boot repair re-queues a milestone whose
     flag is set and whose event is nowhere. Without the acked ledger, every
     successfully-sent milestone would be re-queued on every boot for ever. */
  q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  await q.flush();
  eq('a replay is absorbed and does not duplicate', q.pending().length, 0);
}

console.log('\n== an acknowledged ledger cannot grow without bound ==');
{
  const st = fakeStorage();
  const q = createEventQueue({
    storage: st, deviceToken: 't', baseUrl: '',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ ok: true,
        results: body.events.map((e) => ({ event_id: e.event_id, ok: true, code: 'RECORDED' })) }) };
    }
  });
  for (let i = 0; i < 260; i++) {
    q.enqueue(EV('DELIVERED', 'bulk-' + i));
    if (i % 40 === 0) await q.flush();
  }
  await q.flush();
  ok('the ledger is capped', q.acked().length <= 200, q.acked().length);
  ok('  and keeps the most recent ids',
     q.acked().indexOf('bulk-259') !== -1, q.acked().slice(-3));
}

console.log('\n== a failed flush never loses the work ==');
{
  const st = fakeStorage();
  const q = createEventQueue({
    storage: st, deviceToken: 't', baseUrl: '',
    fetchImpl: async () => { throw new Error('offline'); }
  });
  q.enqueue(EV('DELIVERED', 'ms-DELIVERED-srv_stop_1'));
  const r = await q.flush();
  eq('the flush reports it could not go', r.ok, false);
  eq('  and says it is worth retrying', r.retryable, true);
  eq('  the event is still on the phone', q.pending().length, 1);

  const reopened = createEventQueue({ storage: st, deviceToken: 't' });
  eq('  and survives a force-quit as well', reopened.pending().length, 1);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
