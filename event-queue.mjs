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
  'NOT_YOURS', 'BAD_EVENT_TYPE', 'MISSING_EVENT_ID', 'STOP_CANCELED'
]);

export function createEventQueue(opts = {}) {
  const key = opts.key || DEFAULT_KEY;
  const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : memoryStorage());
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const baseUrl = (opts.baseUrl || '').replace(/\/$/, '');
  let deviceToken = opts.deviceToken || '';

  function load() {
    try {
      const raw = storage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.pending)) return parsed;
    } catch { /* fall through to a fresh queue */ }
    return { pending: [], dead: [] };
  }
  function save(state) {
    storage.setItem(key, JSON.stringify(state));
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
      if (!state.pending.some((e) => e.event_id === stored.event_id)) {
        state.pending.push(stored);
        save(state);
      }
      return stored;
    },

    pending() { return load().pending.slice(); },
    dead() { return load().dead.slice(); },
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
      let sent = 0;

      for (const e of state.pending) {
        const r = byId.get(e.event_id);
        if (!r) { stillPending.push(e); continue; }          // outside this batch
        if (r.ok) { sent += 1; continue; }                    // RECORDED or DUPLICATE_IGNORED → done
        /* THE SERVER'S OWN VERDICT COMES FIRST.

           `retry: false` is the server saying, in the response, that this will
           never succeed. Honouring only a hard-coded list meant every future
           terminal refusal had to be remembered here too — and the one added
           this pass was not. The list stays as the belt; this is the braces. */
        if (r.retry === false || FATAL_CODES.has(r.code)) {
          newlyDead.push({ ...e, code: r.code || 'REFUSED',
                           why: r.message || r.detail || null });
          continue;
        }
        e.attempts += 1;
        stillPending.push(e);
      }

      const next = { pending: stillPending, dead: (state.dead || []).concat(newlyDead) };
      save(next);
      return { ok: true, sent, dead: newlyDead.length, remaining: stillPending.length };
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
