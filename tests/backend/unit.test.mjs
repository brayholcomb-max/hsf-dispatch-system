/* Pure unit tests — no server, no database.
   Covers duplicate canonicalization, the driver sync planner, and the offline
   event queue. FAKE DATA ONLY.
     node tests/backend/unit.test.mjs */

import {
  normalizePhone, normalizeAddress, lastNameOf, sameCustomer,
  contentConflicts, classifyIncoming, canonicalKeyFor
} from '../../functions/_lib/canonical.mjs';
import {
  HSF_SHARED_DATA_ENABLED, configureSharedData, sharedDataEnabled,
  stopSeedFromSnapshot, stopStarted, planRouteSync, applyRouteSync, fetchAssignedRoute
} from '../../driver-sync.mjs';
import { createEventQueue, memoryStorage } from '../../event-queue.mjs';

let failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra ? '  ' + JSON.stringify(extra) : '')); }
  else console.log('PASS ' + label);
}
function eq(label, actual, expected) {
  ok(label + '  got=' + JSON.stringify(actual), actual === expected, { expected });
}

console.log('\n== normalization ==');
eq('phone strips formatting', normalizePhone('(555) 010-0001'), '5550100001');
eq('phone drops US country code', normalizePhone('1-555-010-0001'), '5550100001');
eq('address suffixes normalize', normalizeAddress('2140 Split Rail Lane'), normalizeAddress('2140 split rail ln.'));
eq('address keeps unit numbers apart',
  normalizeAddress('12 Oak St Apt 2') === normalizeAddress('12 Oak St Apt 3'), false);
eq('surname from full name', lastNameOf('Mr. Fake Alpha'), 'alpha');

console.log('\n== duplicate canonicalization ==');
const base = {
  customer_name: 'Fake Alpha', phone: '(555) 010-0001', address: '100 Fake Ridge Ln',
  package: 'SOPHOMORE', service: 'STACKED', source_timestamp: '2026-08-10T14:00:00.000Z'
};
const stored = { id: 'ord_existing', ...base, created_at: base.source_timestamp };

/* 1. exact duplicate */
const exact = classifyIncoming({ ...base, source_timestamp: '2026-08-10T14:09:00.000Z' }, [stored]);
eq('exact duplicate → DUPLICATE', exact.decision, 'DUPLICATE');
eq('exact duplicate attaches to the existing order', exact.orderId, 'ord_existing');

/* 2. partial row + complete row (website form submitted twice, second one
      missing the package selection) */
const partial = classifyIncoming({
  customer_name: 'fake alpha', phone: '555.010.0001', address: '100 fake ridge lane',
  source_timestamp: '2026-08-11T09:00:00.000Z'
}, [stored]);
eq('partial duplicate → DUPLICATE', partial.decision, 'DUPLICATE');

/* 3. same customer, legitimate later order (three weeks on) */
const later = classifyIncoming({ ...base, source_timestamp: '2026-08-31T14:00:00.000Z' }, [stored]);
eq('separate later order → NEW', later.decision, 'NEW');
ok('later order gets a different canonical key',
  canonicalKeyFor({ ...base, source_timestamp: '2026-08-31T14:00:00.000Z' }) !== canonicalKeyFor(base));

/* 4. similar name, different address (and different phone) */
const similarName = classifyIncoming({
  customer_name: 'Fake Alphaa', phone: '(555) 010-7777', address: '900 Other Rd',
  package: 'SOPHOMORE', service: 'STACKED', source_timestamp: '2026-08-10T15:00:00.000Z'
}, [stored]);
eq('similar name, different address → NEW', similarName.decision, 'NEW');

/* 5. same address, different household */
const sameAddr = classifyIncoming({
  customer_name: 'Different Person', phone: '(555) 010-8888', address: '100 Fake Ridge Ln',
  package: 'FRESHMAN', service: 'STACKED', source_timestamp: '2026-08-10T16:00:00.000Z'
}, [stored]);
eq('same address, different household → NEW', sameAddr.decision, 'NEW');

/* 6. same customer, conflicting package, same day → operator decides */
const ambiguous = classifyIncoming({
  ...base, package: 'JUNIOR', source_timestamp: '2026-08-10T18:00:00.000Z'
}, [stored]);
eq('same customer, different package, same day → AMBIGUOUS', ambiguous.decision, 'AMBIGUOUS');
eq('ambiguous still points at one canonical order', ambiguous.orderId, 'ord_existing');

/* guard rails on the comparison primitives */
ok('sameCustomer needs a strong shared signal',
  !sameCustomer({ phone: '', address: '', lastName: 'alpha', name: 'fake alpha' },
                { phone: '', address: '', lastName: 'alpha', name: 'fake alpha' }));
ok('missing fields never conflict',
  !contentConflicts({ package: 'SOPHOMORE', service: '' }, { package: '', service: 'STACKED' }));

console.log('\n== driver sync adapter ==');
eq('feature flag ships OFF', HSF_SHARED_DATA_ENABLED, false);
eq('flag off by default at runtime', sharedDataEnabled(), false);
const offResult = await fetchAssignedRoute();
eq('flag off → adapter does nothing', offResult.enabled, false);

const remote = {
  route: { route_id: 'rte_1', route_date: '2026-08-15', version: 1 },
  stops: [
    { stop_id: 'stp_a', order_id: 'ord_a', stop_sequence: 1, amount_due_display: '109.00',
      snapshot: { name: 'Fake Alpha', phone: '5550100001', address: '100 Fake Ridge Ln',
        pkg: 'SOPHOMORE', service: 'STACKED', amount_due_cents: 10900, expected_home: 'YES',
        review_status: 'ASK', placement_access: 'Left of the garage', time_window: 'MORNING',
        time_commitment: '', notes: '', route_version: 1 } },
    { stop_id: 'stp_b', order_id: 'ord_b', stop_sequence: 2, amount_due_display: '287.62',
      snapshot: { name: 'Fake Bravo', phone: '5550100002', address: '200 Pretend Ct',
        pkg: 'JUNIOR', service: 'DUMPED', amount_due_cents: 28762, expected_home: 'NO',
        review_status: 'ASK', placement_access: 'Gravel drive', time_window: '',
        time_commitment: '', notes: '', route_version: 1 } }
  ]
};

const seed = stopSeedFromSnapshot(remote.stops[0]);
eq('snapshot → driver field names (name)', seed.name, 'Fake Alpha');
eq('amount arrives as a dollar STRING', seed.amountDue, '109.00');
eq('title is never guessed', seed.title, '');
eq('shared ids ride along for event reporting', seed.sharedStopId, 'stp_a');

const freshPlan = planRouteSync({ stops: [] }, remote);
eq('no local shared route → INSTALL', freshPlan.action, 'INSTALL');
eq('installs both stops', freshPlan.add.length, 2);

const makeStop = () => ({ id: 'local_' + Math.random().toString(16).slice(2, 8), flow: {}, status: 'PENDING' });
const installed = applyRouteSync({ stops: [] }, remote, freshPlan, makeStop);
eq('install produces 2 local stops', installed.stops.length, 2);
eq('install records the route version', installed.sharedRoute.version, 1);
eq('no manual Add Stop was needed', installed.stops.every((s) => !!s.sharedOrderId), true);

const localShift = { sharedRoute: installed.sharedRoute, stops: installed.stops };
eq('same version again → UP_TO_DATE', planRouteSync(localShift, remote).action, 'UP_TO_DATE');

/* A ROUTE CAN CHANGE WITHOUT ITS VERSION CHANGING (5.0H.19).

   `/api/operator/routes/:id/stops` deliberately holds the APPROVED version
   until the Operator approves again — that is asserted behaviour, so a driver
   can tell "this is the day I was sent". It can also add or remove stops on
   that approved route. This function returned UP_TO_DATE on a matching version
   WITHOUT looking at the stops, so a customer could be taken off a driver's
   route, or added to it, and the phone would compare one number and never look
   at the list. The driver would go to somebody who cancelled, or never hear
   about somebody who was added.

   Same version, DIFFERENT stops, is not up to date. */
{
  const removedOne = { route: { ...remote.route }, stops: [remote.stops[0]] };
  const p1 = planRouteSync(localShift, removedOne);
  eq('a stop removed at the same version is NOT up to date', p1.action, 'UPDATE_AVAILABLE');
  eq('  and the removal is named', p1.remove.length, 1);
  ok('  with a reason about the customers, not the version',
    /which customers are on your route/i.test(p1.reason), p1.reason);

  const addedOne = {
    route: { ...remote.route },
    stops: remote.stops.concat([{
      stop_id: 'stp_new', order_id: 'ord_new', stop_sequence: 3,
      snapshot: { name: 'Added Customer', address: '9 New Rd' } }])
  };
  const p2 = planRouteSync(localShift, addedOne);
  eq('a stop added at the same version is NOT up to date', p2.action, 'UPDATE_AVAILABLE');
  eq('  and the addition is named', p2.add.length, 1);

  /* REORDERING IS A CHANGE TOO.

     Comparing which customers are on the route — a SET — caught an added or
     removed one and missed everything else. Two stops swapped is the identical
     set, and it is the difference between reaching a customer promised eleven
     o'clock at ten and reaching them at one. */
  const reversed = {
    route: { ...remote.route },
    stops: [{ ...remote.stops[1], stop_sequence: 1 },
            { ...remote.stops[0], stop_sequence: 2 }]
  };
  eq('the same customers in a different order is NOT up to date',
    planRouteSync(localShift, reversed).action, 'UPDATE_AVAILABLE');

  /* And a changed truckload band, which the driver loads from. */
  const rebanded = {
    route: { ...remote.route },
    stops: remote.stops.map((rs, i) => ({ ...rs, load_index: i === 1 ? 2 : 1 }))
  };
  eq('a changed barn-reload band is NOT up to date',
    planRouteSync(localShift, rebanded).action, 'UPDATE_AVAILABLE');

  /* Identical version AND identical stops is the only thing that is up to
     date — the fast path must still exist, or every sync becomes a prompt. */
  eq('identical version and identical stops IS up to date',
    planRouteSync(localShift, remote).action, 'UP_TO_DATE');
}

/* Operator reorders and adds a stop → version 2 */
const remoteV2 = {
  route: { ...remote.route, version: 2 },
  stops: [
    { ...remote.stops[1], stop_sequence: 1 },
    { ...remote.stops[0], stop_sequence: 2 },
    { stop_id: 'stp_c', order_id: 'ord_c', stop_sequence: 3, amount_due_display: '39.00',
      snapshot: { name: 'Fake Chester', pkg: 'FRESHMAN', service: 'STACKED', amount_due_cents: 3900,
        expected_home: 'YES', review_status: 'ALREADY', route_version: 2 } }
  ]
};
const v2plan = planRouteSync(localShift, remoteV2);
eq('newer version → UPDATE_AVAILABLE (never silent)', v2plan.action, 'UPDATE_AVAILABLE');
eq('one genuinely new stop', v2plan.add.length, 1);
eq('two existing stops refreshed', v2plan.update.length, 2);

/* Driver has already started stop A: it must be protected. */
localShift.stops[0].flow.serviceStartedAt = Date.now();
ok('started stop is detected', stopStarted(localShift.stops[0]));
const v2planStarted = planRouteSync(localShift, remoteV2);
eq('started stop is protected, not rewritten', v2planStarted.protectedStops.length, 1);
eq('only the untouched stop is updated', v2planStarted.update.length, 1);

const appliedV2 = applyRouteSync(localShift, remoteV2, v2planStarted, makeStop);
eq('update keeps the in-progress stop', appliedV2.stops.some((s) => s.flow && s.flow.serviceStartedAt), true);
eq('update adds the new stop', appliedV2.stops.length, 3);
eq('stops end up in the operator’s order',
  appliedV2.stops.map((s) => s.sharedOrderId).join(','), 'ord_b,ord_a,ord_c');

/* Operator removes an unstarted stop → it goes; a started one would stay. */
const remoteV3 = { route: { ...remote.route, version: 3 }, stops: [remoteV2.stops[0]] };
const v3plan = planRouteSync({ sharedRoute: appliedV2.sharedRoute, stops: appliedV2.stops }, remoteV3);
ok('removals only include unstarted stops', v3plan.remove.every((r) => !r.started));
ok('a started stop dropped by the operator is kept and reported',
  v3plan.keptBecauseStarted.length >= 1, { kept: v3plan.keptBecauseStarted.length });

console.log('\n== offline event queue ==');
const q = createEventQueue({ storage: memoryStorage(), baseUrl: '', deviceToken: 'tok', fetchImpl: async () => { throw new Error('offline'); } });
const ev1 = q.enqueue({ route_stop_id: 'stp_a', event_type: 'COMPLETE', payload: { pkg: 'SOPHOMORE' } });
ok('event gets a UUID', !!ev1.event_id);
eq('queued locally first', q.size(), 1);
q.enqueue({ ...ev1 });
eq('re-enqueue of the same id does not duplicate', q.size(), 1);

const offlineFlush = await q.flush();
eq('offline flush is retryable', offlineFlush.retryable, true);
eq('nothing is lost while offline', q.size(), 1);

/* Now "come back online". The server records it once and reports DUPLICATE on
   the retry — both are acknowledgements, so the queue drains either way. */
let posted = 0;
const q2 = createEventQueue({
  storage: memoryStorage(), deviceToken: 'tok',
  fetchImpl: async (url, opts) => {
    posted += 1;
    const body = JSON.parse(opts.body);
    return new Response(JSON.stringify({
      ok: true,
      results: body.events.map((e) => ({
        event_id: e.event_id, ok: true,
        status: posted === 1 ? 'RECORDED' : 'DUPLICATE_IGNORED'
      }))
    }), { status: 200 });
  }
});
const evA = q2.enqueue({ route_stop_id: 'stp_a', event_type: 'PAYMENT', payload: { method: 'CASH' } });
const first = await q2.flush();
eq('flush sends the event', first.sent, 1);
eq('queue drains on success', q2.size(), 0);
q2.enqueue(evA);                       // simulate a duplicate re-queue after a crash
const second = await q2.flush();
eq('server-side duplicate also drains', second.sent, 1);
eq('no event is stuck', q2.size(), 0);

const q3 = createEventQueue({
  storage: memoryStorage(), deviceToken: 'tok',
  fetchImpl: async () => new Response(JSON.stringify({
    ok: true, results: [{ event_id: 'bad', ok: false, code: 'NOT_YOURS' }]
  }), { status: 200 })
});
q3.enqueue({ event_id: 'bad', route_stop_id: 'stp_someone_else', event_type: 'COMPLETE' });
const deadFlush = await q3.flush();
eq('permanently rejected events go to dead-letter', deadFlush.dead, 1);
eq('and stop retrying forever', q3.size(), 0);

/* A CANCELLED STOP IS TERMINAL, AND THE PHONE HAS TO BELIEVE IT (5.0H.21).

   The server refuses a COMPLETE for a cancelled stop with STOP_CANCELED and
   retry: false. The queue honoured a hard-coded list of fatal codes and not the
   server's own verdict, and the new code was not on the list — so a phone that
   completed a stop just before it was cancelled kept the event forever:
   Settings reported unsent work that could never send, and every reconnect
   replayed a request the server had explicitly refused. */
const q4 = createEventQueue({
  storage: memoryStorage(), deviceToken: 'tok',
  fetchImpl: async () => new Response(JSON.stringify({
    ok: true, results: [{ event_id: 'cx', ok: false, code: 'STOP_CANCELED',
      retry: false, message: 'That customer cancelled. Do not deliver to them.' }]
  }), { status: 200 })
});
q4.enqueue({ event_id: 'cx', route_stop_id: 'stp_cancelled', event_type: 'COMPLETE' });
const cxFlush = await q4.flush();
eq('a cancelled stop stops being retried', cxFlush.dead, 1);
eq('  and leaves nothing pending', q4.size(), 0);

/* AND ANY future terminal refusal, without this list having to be updated. The
   list is the belt; the server's own `retry: false` is the braces. */
const q5 = createEventQueue({
  storage: memoryStorage(), deviceToken: 'tok',
  fetchImpl: async () => new Response(JSON.stringify({
    ok: true, results: [{ event_id: 'nu', ok: false, code: 'SOME_FUTURE_REFUSAL',
      retry: false, message: 'Never going to work.' }]
  }), { status: 200 })
});
q5.enqueue({ event_id: 'nu', route_stop_id: 'stp_x', event_type: 'COMPLETE' });
const futureFlush = await q5.flush();
eq('a code this queue has never heard of is honoured when retry is false',
  futureFlush.dead, 1);
eq('  and nothing is left retrying', q5.size(), 0);

/* A retryable failure must STILL be retried — the change must not turn every
   refusal into a dead letter. */
const q6 = createEventQueue({
  storage: memoryStorage(), deviceToken: 'tok',
  fetchImpl: async () => new Response(JSON.stringify({
    ok: true, results: [{ event_id: 'rt', ok: false, code: 'NOT_RECORDED', retry: true }]
  }), { status: 200 })
});
q6.enqueue({ event_id: 'rt', route_stop_id: 'stp_y', event_type: 'COMPLETE' });
const retryFlush = await q6.flush();
eq('a retryable failure is kept for another try', retryFlush.dead, 0);
eq('  and stays in the queue', q6.size(), 1);

console.log('\n' + (failures ? 'UNIT FAILURES: ' + failures : 'ALL UNIT TESTS PASS'));
process.exit(failures ? 1 : 0);
