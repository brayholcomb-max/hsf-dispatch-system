/* A FIXTURE SATURDAY THAT IS PROVABLY EMPTY (5.0H.56 continuation).
 *
 * Suites pick a far-future delivery date so their fixtures never touch real
 * work, and the convention for that is `base + 16 * RUN_BLOCK` where RUN_BLOCK
 * is derived from the millisecond the run started. That keeps two runs of the
 * SAME suite apart, which is what it was written for.
 *
 * It does not keep two DIFFERENT suites apart, and the arithmetic is not
 * obviously safe: `scheduling.test.mjs` uses `300 + n + 16 * block` and a suite
 * using `3800 + 16 * block` collides with it whenever the two blocks differ by
 * the right amount — which is a property nobody can check by reading either
 * file. That is exactly what happened in the release gate: a driver given a
 * one-Junior truck to prove an oversized order is refused ended up sharing a
 * Saturday with another suite's customers, the planner put the big order on
 * somebody else's larger truck, approval correctly succeeded, and a suite that
 * was right about the product failed.
 *
 * Both runs were correct. The DAY was shared, and nothing in either file could
 * have told you so.
 *
 * SO THE DAY IS PROVED EMPTY INSTEAD OF ASSUMED EMPTY. The candidate is asked
 * of the server; if anything is already scheduled on it, the next Saturday is
 * tried. This cannot collide with any scheme, present or future, because it
 * does not reason about schemes — it looks.
 */

const SATURDAY = 6;

function nextSaturdayFrom(ms) {
  const d = new Date(ms);
  return new Date(d.getTime() + ((SATURDAY - d.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
}

/* `seed` separates suites deterministically before the emptiness check ever
   runs, so the common case takes one request rather than several. It is a
   starting point, not the guarantee. */
export function candidateDay(seed = 0, offsetDays = 0) {
  const stamp = Date.now();
  const block = (((stamp % 100000) * 7919) % 4000);
  const base = 3800 + (Math.abs(Number(seed) || 0) % 97) * 13;
  return nextSaturdayFrom(stamp + 86400000 * (base + 16 * block + offsetDays));
}

/* Ask the server for a Saturday with nothing on it.
 *
 * `fetchJson(path)` is supplied by the caller so this file needs no opinion
 * about tokens or base URLs. `count` is how many CONSECUTIVE empty Saturdays
 * are needed — a suite that uses "this week and five weeks later" should ask
 * for what it will actually use rather than discovering the second one is
 * occupied halfway through.
 */
export async function emptyDays(fetchJson, { seed = 0, count = 1, tries = 40 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const days = [];
    for (let i = 0; i < count; i++) {
      days.push(candidateDay(seed + attempt * 7919, attempt * 7 + i * 7));
    }
    if (new Set(days).size !== days.length) continue;

    let clean = true;
    for (const day of days) {
      const board = await fetchJson('/api/operator/assignment-board?date=' + day);
      const cards = (board && (board.orders || board.cards)) || [];
      /* Availability counts too: a driver who said yes on this day belongs to
         somebody else's fixture and will be planned into ours. */
      const avail = await fetchJson('/api/operator/availability?date=' + day);
      const answered = ((avail && avail.drivers) || [])
        .filter((d) => String(d.response || '').toUpperCase() !== 'NOT_ASKED');
      if (cards.length || answered.length) { clean = false; break; }
    }
    if (clean) return days;
  }
  /* Never silently return a dirty day: a suite that quietly shares a Saturday
     is the defect this file exists to remove. */
  throw new Error('No empty fixture Saturday found after ' + tries + ' attempts');
}

export async function emptyDay(fetchJson, opts = {}) {
  const [day] = await emptyDays(fetchJson, { ...opts, count: 1 });
  return day;
}
