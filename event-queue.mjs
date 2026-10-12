/* Offline event queue (Pass 5.0A, parallel infrastructure).

   NOT a replacement for the Driver app's Outbox. The Outbox is about a human
   obligation — "did you actually send that text?" — and stays exactly as it is.
   This queue is about machine facts reaching the server eventually.

   Contract:
     1. Every write is saved locally FIRST.
     2. Each event carries a UUID generated once, before the first attempt.
     3. The queue survives reloads (localStorage, or any injected storage).
     4. flush() retries when online.
     5. The server dedupes by event_id, so a retry can never double-count.
     6. Acknowledged events (recorded OR duplicate-ignored) leave the queue.
     7. Permanently-invalid events go to a dead-letter list instead of
        spinning forever. */

const DEFAULT_KEY = 'hsfEventQueue_v1';

/* How many acknowledged event ids to remember. A Saturday is a few dozen
   events; 200 covers several days of them without the queue growing without
   bound on a phone that is never reinstalled. */
const ACK_MEMORY = 200;

function uuid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'ev-' + Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 10);
}

/* Codes the server will never accept no matter how many times we retry.

   STOP_CANCELED belongs here for the same reason the others do: the customer
   called off, the server has said so, and no amount of signal changes that.
   Without it, a phone that completed a stop just before it was cancelled kept
   the event forever — Settings reported unsent work that would never send, and
   every reconnect replayed a request the server had explicitly refused.

   That defeated the point of the terminal refusal added in Part 1: the server
   was saying "stop, and here is why", and the phone was not listening. */
const FATAL_CODES = new Set([
  'NOT_YOURS', 'BAD_EVENT_TYPE', 'MISSING_EVENT_ID', 'STOP_CANCELED',
  /* P2R: a stop a re-plan moved off this driver's route. No amount of signal
     puts it back; the updated route is where the driver goes next. */
  'STOP_REMOVED',
  /* livefix-2: a tap for a stop that was finished on an earlier day. The server kept it for the office and
     refused it; retrying cannot change the day. The answer carries fetch_route: the phone asks for today's. */
  'STOP_DAY_OVER'
]);

export function createEventQueue(opts = {}) {
  const key = opts.key || DEFAULT_KEY;
  const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : memoryStorage());
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');
  let deviceToken = opts.deviceToken || '';

  /* A CORRUPT QUEUE IS NOT AN EMPTY QUEUE (5.0H.61 → 5.0H.62).

     This used to catch a parse failure and return `{ pending: [], dead: [] }`.
     The next `save()` then wrote that empty object over the raw bytes, so a
     phone whose queue had been damaged — a half-written record, a quota abort
     mid-write — silently threw away every unsent delivery and payment on it and
     left no way to find out what had been lost.

     Now the raw text is copied to a quarantine key first and a flag is raised.
     The queue still starts empty, because a queue that cannot be parsed cannot
     be replayed, but the evidence survives and somebody is told. */
  let corruptionSeen = null;
  function load() {
    let raw = null;
    try { raw = storage.getItem(key); } catch (e) {
      corruptionSeen = { kind: 'UNREADABLE', at: new Date().toISOString(),
                         message: String((e && e.message) || e) };
      return { pending: [], dead: [], acked: [] };
    }
    if (!raw) return { pending: [], dead: [] };
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.pending)) {
        if (!Array.isArray(parsed.dead)) parsed.dead = [];
        if (!Array.isArray(parsed.acked)) parsed.acked = [];
        return parsed;
      }
      throw new Error('queue is not the shape a queue has');
    } catch (e) {
      corruptionSeen = { kind: 'CORRUPT', at: new Date().toISOString(),
                         message: String((e && e.message) || e), bytes: raw.length };
      /* Keep the evidence. Best-effort: if this write fails too the phone is in
         real trouble and the flag above is what will say so. */
      try { storage.setItem(key + '_corrupt', raw); } catch { /* nothing more to do */ }
      return { pending: [], dead: [], acked: [] };
    }
  }

  /* EVERY WRITE IS VERIFIED, AND A FAILED WRITE SAYS SO (5.0H.62).

     `storage.setItem` throws on quota and in private-mode-like conditions, and
     it can also silently do nothing. The old `save()` did neither: it let the
     throw escape into a caller that swallowed it, so the app went on believing
     a business fact was safe when nothing had been written anywhere.

     This returns true only when the bytes can be read back. */
  function save(state) {
    const text = JSON.stringify(state);
    try {
      storage.setItem(key, text);
      const back = storage.getItem(key);
      return back === text;
    } catch { return false; }
  }

  return {
    setDeviceToken(t) { deviceToken = t || ''; },

    /* Local-first: returns the stored event, including its event_id, so the
       caller can reference it immediately even with no signal. */
    enqueue(event) {
      const state = load();
      const stored = {
        event_id: event.event_id || uuid(),
        route_stop_id: event.route_stop_id,
        event_type: event.event_type,
        payload: event.payload === undefined ? null : event.payload,
        client_created_at: event.client_created_at || new Date().toISOString(),
        attempts: 0
      };
      /* Re-enqueuing the same event_id is a no-op, not a second copy. */
      if (state.pending.some((e) => e.event_id === stored.event_id)) {
        stored.durable = true;              // already safely on this phone
        return stored;
      }
      state.pending.push(stored);
      /* THE CALLER HAS TO KNOW WHETHER THIS SURVIVED. A milestone may only be
         shown as recorded once `durable` is true. */
      stored.durable = save(state);
      return stored;
    },

    /* Was the last read damaged? Read once and cleared, so the app can raise it
       exactly once rather than every time it looks at the queue. */
    takeCorruption() { const c = corruptionSeen; corruptionSeen = null; return c; },
    corruptRaw() { try { return storage.getItem(key + '_corrupt'); } catch { return null; } },
    clearCorruptRaw() { try { storage.removeItem(key + '_corrupt'); } catch { /* fine */ } },

    /* A HARMLESS STRUCTURAL PROBE (5.0H.62, Phase 3). Proves this phone can
       actually persist and read back a queue-shaped write, without inventing a
       business event to find out. */
    probe() {
      const probeKey = key + '_probe';
      const text = JSON.stringify({ probe: true, at: Date.now() });
      try {
        storage.setItem(probeKey, text);
        const back = storage.getItem(probeKey);
        storage.removeItem(probeKey);
        return back === text;
      } catch { return false; }
    },

    pending() { return load().pending.slice(); },
    dead() { return load().dead.slice(); },
    acked() { return (load().acked || []).slice(); },
    size() { return load().pending.length; },

    /* Send everything pending. Never throws: a failed flush leaves the queue
       intact so the next attempt can try again. */
    async flush(limit = 50) {
      const state = load();
      if (!state.pending.length) return { ok: true, sent: 0, remaining: 0 };
      if (!fetchImpl) return { ok: false, retryable: true, error: 'NO_FETCH', remaining: state.pending.length };
      if (!deviceToken) return { ok: false, retryable: true, error: 'NO_DEVICE_TOKEN', remaining: state.pending.length };

      const batch = state.pending.slice(0, limit);
      let res, data;
      try {
        res = await fetchImpl(baseUrl + '/api/driver/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + deviceToken },
          body: JSON.stringify({
            events: batch.map((e) => ({
              event_id: e.event_id,
              route_stop_id: e.route_stop_id,
              event_type: e.event_type,
              payload: e.payload,
              client_created_at: e.client_created_at
            }))
          })
        });
      } catch {
        batch.forEach((e) => { e.attempts += 1; });
        save(state);
        return { ok: false, retryable: true, error: 'OFFLINE', remaining: state.pending.length };
      }

      try { data = await res.json(); } catch { data = null; }

      if (res.status === 401 || res.status === 403) {
        /* Flagged so the app can show the repair state. Queued events are kept:
           if the phone is paired again they are still worth sending. */
        return {
          ok: false, retryable: false, unauthorized: true,
          error: 'DEVICE_NOT_AUTHORIZED', remaining: state.pending.length
        };
      }
      if (!res.ok || !data || data.ok === false) {
        batch.forEach((e) => { e.attempts += 1; });
        save(state);
        return {
          ok: false, retryable: true,
          error: (data && data.error && data.error.message) || ('HTTP ' + res.status),
          remaining: state.pending.length
        };
      }

      const byId = new Map((data.results || []).map((r) => [r.event_id, r]));
      const stillPending = [], newlyDead = [];
      let sent = 0, dayOver = 0;

      const newlyAcked = [];
      for (const e of state.pending) {
        const r = byId.get(e.event_id);
        if (!r) { stillPending.push(e); continue; }          // outside this batch
        /* RECORDED or DUPLICATE_IGNORED → done, and the id is remembered.

           WHY REMEMBER IT (5.0H.62). An acknowledged event leaves the queue,
           which is correct. But the boot repair added this pass looks for a
           milestone whose flag is set and whose event is nowhere in the queue,
           and re-queues it — so without a record of what has been acknowledged,
           every successful send would be re-queued on the next boot, for ever.
           A short ledger of ids closes that loop. */
        if (r.ok) { sent += 1; newlyAcked.push(e.event_id); continue; }
        /* THE SERVER'S OWN VERDICT COMES FIRST.

           `retry: false` is the server saying, in the response, that this will
           never succeed. Honouring only a hard-coded list meant every future
           terminal refusal had to be remembered here too — and the one added
           this pass was not. The list stays as the belt; this is the braces. */
        if (r.retry === false || FATAL_CODES.has(r.code)) {
          newlyDead.push({ ...e, code: r.code || 'REFUSED',
                           why: r.message || r.detail || null });
          if (r.code === 'STOP_DAY_OVER' || r.fetch_route === true) dayOver += 1;
          continue;
        }
        e.attempts += 1;
        stillPending.push(e);
      }

      /* Bounded: this is a loop-breaker, not an audit log. The server is the
         audit log, and it dedupes anyway, so the worst case of falling off the
         end of this list is one harmless re-send. */
      const acked = (state.acked || []).concat(newlyAcked).slice(-ACK_MEMORY);
      const next = { pending: stillPending, acked,
                     dead: (state.dead || []).concat(newlyDead) };
      save(next);
      return { ok: true, sent, dead: newlyDead.length, remaining: stillPending.length,
               ...(dayOver ? { dayOver } : {}) };
    },

    clearDead() {
      const state = load();
      save({ pending: state.pending, dead: [] });
    }
  };
}

/* Storage shim so the queue is unit-testable without a browser. */
export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); }
  };
}
