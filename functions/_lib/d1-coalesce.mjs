/* READS ASKED TOGETHER TRAVEL TOGETHER (OCP1, 2026-09-22).
 *
 * THE MEASUREMENT. Production TODAY took 7.6–8.0 s. A D1 round trip from a Pages Function to
 * HSF's database costs ~45 ms (98 sequential COUNTs took 4.2–4.8 s), and TODAY made 161 of them
 * on an ordinary Monday — every one awaited before the next was sent. The SQL itself is
 * sub-millisecond at HSF's size; the screen was slow because it asked one question at a time.
 *
 * THE MECHANISM. Wrap the binding once per request. Reads (`all`, `first`) issued in the same
 * turn of the event loop are queued and sent as ONE `db.batch()` — D1's own API for exactly
 * this, one network round trip for many statements. So a caller that starts independent reads
 * together (`Promise.all`) pays for one trip, however many modules those reads live in, and no
 * helper had to be rewritten into a "statements + interpreter" pair to get there.
 *
 * WHAT IT NEVER CHANGES.
 *   - Writes (`run`, and any `batch()` a caller builds) go straight through, in the order they
 *     were issued, never merged with reads and never reordered.
 *   - A caller that awaits each read in turn gets exactly the old behaviour: a batch of one is
 *     sent as a plain statement.
 *   - A batch runs as a transaction, so one failing statement would fail its neighbours. If a
 *     coalesced batch fails, each statement is re-sent on its own, so every caller gets its OWN
 *     result or its OWN error — a helper that `.catch()`es a missing table still does.
 *
 * `trips` counts what actually crossed the network, so TODAY can report it and a test can pin it.
 */
export function coalescingDb(db, { windowMs = 0, trace = false } = {}) {
  const stats = { trips: 0, statements: 0, batches: 0, fallbacks: 0, writes: 0 };
  /* A TRACE, ONLY WHEN ASKED (today-speed-2): each trip's kind, size and first statement, so a slow screen can be read
     trip by trip in a test world. Never on in production (the caller only asks under HSF_TEST_CONTROLS). */
  const t0 = Date.now();
  if (trace) stats.trace = [];
  const note = (kind, n, sql, where) => { if (stats.trace) stats.trace.push({ at: Date.now() - t0, kind, n, sql: String(sql || '').replace(/\s+/g, ' ').trim().slice(0, 90), where: where || null }); };
  const caller = () => { if (!stats.trace) return null; const st = String(new Error().stack || '').split('\n').slice(2)
    .filter((l) => !/d1-coalesce/.test(l)).slice(0, 3).map((l) => l.replace(/^\s*at\s*/, '').replace(/\(?(file:\/\/)?[^()]*\/functions\//, '').replace(/\)$/, '')); return st.join(' < '); };
  let queue = [];
  let timer = null;

  const real = (s) => (s && s.__coalesced ? s.__real() : s);

  const settle = (item, res) => {
    if (item.mode === 'first') {
      const row = (res && res.results && res.results[0]) || null;
      item.resolve(item.col === undefined ? row : (row ? row[item.col] : null));
    } else {
      item.resolve(res);
    }
  };
  const single = (item) => {
    stats.trips++;
    note('read', 1, item.stmt.__sql, item.where);
    const st = item.stmt.__real();
    const p = item.mode === 'first' ? st.first(item.col) : st.all();
    return p.then(item.resolve, item.reject);
  };

  async function flush() {
    timer = null;
    const items = queue;
    queue = [];
    stats.statements += items.length;
    if (items.length === 1) return single(items[0]);
    stats.trips++;
    stats.batches++;
    note('reads', items.length, items.map((i) => i.stmt.__sql).slice(0, 3).join(' | '), items[0].where);
    let results;
    try {
      results = await db.batch(items.map((i) => i.stmt.__real()));
    } catch {
      /* One statement failed and took the transaction with it. Re-send each alone so the
         failure lands on the caller who owns it and nobody else. */
      stats.fallbacks++;
      stats.trips--;
      await Promise.all(items.map(single));
      return;
    }
    items.forEach((item, i) => settle(item, results[i]));
  }

  const enqueue = (stmt, mode, col) => new Promise((resolve, reject) => {
    queue.push({ stmt, mode, col, resolve, reject, where: caller() });
    if (!timer) timer = setTimeout(flush, windowMs);
  });

  const statement = (sql, args) => ({
    __coalesced: true,
    __sql: sql,
    __real: () => (args ? db.prepare(sql).bind(...args) : db.prepare(sql)),
    bind: (...a) => statement(sql, a),
    all: () => enqueue(statement(sql, args), 'all'),
    first: (col) => enqueue(statement(sql, args), 'first', col),
    run: () => { stats.trips++; stats.statements++; stats.writes++; note('run', 1, sql); return statement(sql, args).__real().run(); },
    raw: (...o) => { stats.trips++; stats.statements++; return statement(sql, args).__real().raw(...o); }
  });

  return {
    __coalescing: true,
    stats,
    raw: db,
    prepare: (sql) => statement(sql, null),
    batch: (stmts) => {
      stats.trips++;
      stats.writes++;
      stats.statements += (stmts || []).length;
      note('write-batch', (stmts || []).length, (stmts || []).slice(0, 2).map((x) => (x && x.__sql) || '?').join(' | '));
      return db.batch((stmts || []).map(real));
    },
    exec: (...a) => { stats.trips++; stats.writes++; return db.exec(...a); },
    dump: (...a) => db.dump(...a)
  };
}
