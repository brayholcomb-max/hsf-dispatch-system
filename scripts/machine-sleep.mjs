/* DID THE MAC SLEEP WHILE THIS RAN? (gate-reliability-2)
 *
 * THE FINDING. All three flakes classified on 2026-10-01 (browser/repeat-revenue "APPROVE not
 * stored", browser/operator-large-text "Runtime.evaluate timed out", browser/sheet-geometry "the
 * sheet opens with its own content") happened while this MacBook was in CLAMSHELL SLEEP: lid
 * closed, on battery. `pmset -g log` shows "Entering Sleep state due to 'Clamshell Sleep'" and then
 * a "Maintenance Sleep" / "DarkWake" cycle every few seconds to a minute until the lid opened:
 * 14:01-14:10 and 14:22-14:34 local (the rehearsal's long batch and its standalone re-runs), and
 * 16:21-16:33 (three failing sheet-geometry repetitions during this investigation, on the
 * production commit, with the next two green). In a dark wake the run limps on: timers that should
 * have fired seconds apart fire together, a CDP call's 30 s budget expires against a frozen Chrome,
 * and wrangler's dev proxy finds its loopback connection to the app gone ("Network connection
 * lost" for a POST). None of it is the product, and from inside a suite it looks exactly like it.
 * caffeinate cannot prevent it on battery with the lid closed (memory: hsf-gate-needs-lid-open).
 *
 * WHAT THIS DOES. It does not prevent anything and it changes no verdict. It lets a runner say,
 * next to a failure, "the machine slept N s during this suite" with pmset's own lines as evidence:
 *
 *   sleepClock() / sleptMsSince(clock)  wall clock minus the monotonic clock. Node's hrtime does not
 *                                       advance while macOS sleeps; Date.now() does. Free to call.
 *   sleepEventsBetween(from, to)        pmset's Sleep / DarkWake / Wake lines in a window (macOS;
 *                                       about 2.5 s, so only called once a gap has been seen).
 */
import { execFileSync } from 'node:child_process';

/** A reading of both clocks. */
export function sleepClock() {
  return { wall: Date.now(), mono: Number(process.hrtime.bigint() / 1000000n) };
}
/** Milliseconds the machine was suspended since `clock` (0 when it never slept). */
export function sleptMsSince(clock) {
  const now = sleepClock();
  return Math.max(0, (now.wall - clock.wall) - (now.mono - clock.mono));
}

/** pmset -g log lines, parsed: every Sleep / DarkWake / Wake between `fromMs` and `toMs`. */
export function parsePmsetSleeps(text, fromMs = -Infinity, toMs = Infinity) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    /* The lid closing turns the display off ~5 s BEFORE "Entering Sleep"; a suite can die in between
       (2026-10-01 19:00:52, the DevTools socket closed at that moment). */
    const d = line.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\s+Notification\s+Display is turned off/);
    if (d) {
      const at = Date.parse(d[1] + 'T' + d[2] + d[3] + ':' + d[4]);
      if (at >= fromMs && at <= toMs) out.push({ at: new Date(at).toISOString(), kind: 'DISPLAY_OFF', why: 'display turned off', battery: null });
      continue;
    }
    const m = line.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\s+(Sleep|DarkWake|Wake)(?:\t| {2,})\s*(.*)$/);
    if (!m) continue;
    const at = Date.parse(m[1] + 'T' + m[2] + m[3] + ':' + m[4]);
    if (!(at >= fromMs && at <= toMs)) continue;
    const kind = m[5] === 'Sleep' ? 'SLEEP' : m[5] === 'DarkWake' ? 'DARKWAKE' : 'WAKE';
    const why = (m[6].match(/due to '([^']+)'/) || m[6].match(/due to ([^:]+?)(?:\s*\/|\s+Using|$)/) || [])[1] || '';
    out.push({ at: new Date(at).toISOString(), kind, why: why.trim().slice(0, 60),
      battery: /Using Batt/.test(m[6]) ? true : /Using AC/.test(m[6]) ? false : null });
  }
  return out;
}

/** The machine's own record of sleeping in a window. [] off macOS or when pmset is unavailable. */
export function sleepEventsBetween(fromMs, toMs) {
  if (process.platform !== 'darwin') return [];
  try {
    const text = execFileSync('/usr/bin/pmset', ['-g', 'log'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30000 });
    return parsePmsetSleeps(text, fromMs, toMs);
  } catch { return []; }
}

/** One line a runner can print and record. Null when the machine stayed awake.
 *  `alsoAskPmset`: consult pmset even when the clocks agree (used for every non-PASS suite, so the
 *  classification never rests on the clock comparison alone). */
export function describeSleep(clock, endWall = Date.now(), { thresholdMs = 2000, alsoAskPmset = false } = {}) {
  let slept = sleptMsSince(clock);
  if (slept < thresholdMs && !alsoAskPmset) return null;
  /* Up to 30 s after the end: a suite killed by the lid closing ends just BEFORE pmset logs the sleep. */
  const events = sleepEventsBetween(clock.wall - 1000, endWall + 30000);
  if (slept < thresholdMs && !events.some((e) => e.kind === 'SLEEP')) return null;
  const first = events.find((e) => e.kind === 'SLEEP');
  const lidAt = events.find((e) => e.kind === 'DISPLAY_OFF');
  return { slept_ms: slept, events: events.slice(0, 12), event_count: events.length,
    words: 'HARNESS_MACHINE_SLEPT: ' + (slept >= thresholdMs ? 'the Mac was asleep ~' + Math.round(slept / 1000) + ' s during this run'
      : 'the Mac went to sleep as this run ended') +
      (first ? ' (pmset: ' + (lidAt ? 'display off ' + lidAt.at + ', then ' : '') + first.why + (first.battery ? ', on battery' : '') + ' at ' + first.at + ', ' + events.length + ' sleep/wake events)' : '') +
      '; a closed lid on battery sleeps the Mac even under caffeinate' };
}
