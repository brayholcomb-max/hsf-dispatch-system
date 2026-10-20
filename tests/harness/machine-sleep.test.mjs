/* scripts/machine-sleep.mjs — saying when the Mac slept under a run (gate-reliability-2).
 *
 *   node tests/harness/machine-sleep.test.mjs
 *
 * Starts nothing. The pmset lines are verbatim (trimmed) from this machine's `pmset -g log` on
 * 2026-10-01, the clamshell sleep that sat under the three classified flakes. */
import { parsePmsetSleeps, sleepClock, sleptMsSince, describeSleep } from '../../scripts/machine-sleep.mjs';

let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const LOG = [
  "2026-10-01 16:21:23 -0400 Notification        \tDisplay is turned off                                                      \t          ",
  "2026-10-01 16:21:28 -0400 Sleep               \tEntering Sleep state due to 'Clamshell Sleep':TCPKeepAlive=active Using Batt (Charge:24%) 5 secs   ",
  "2026-10-01 16:21:29 -0400 Wake Requests       \t[process=dasd request=SleepService deltaSecs=898]",
  "2026-10-01 16:21:33 -0400 DarkWake            \tDarkWake from Deep Idle [CDNP] : due to smc.sysState.Wake(0x70070000) wifibt SMC.OutboxNotEmpty/ Using BATT (Charge:24%) 22 secs   ",
  "2026-10-01 16:21:55 -0400 Sleep               \tEntering Sleep state due to 'Maintenance Sleep':TCPKeepAlive=active Using Batt (Charge:24%) 69 secs   ",
  "2026-10-01 16:32:56 -0400 Wake                \tWake from Deep Idle [CDNVA] : due to smc.sysState.Wake(0x70070000) lid SMC.OutboxNotEmpty RTP.multi-touch/UserAct Using BATT (Charge:23%)  ",
  "2026-10-01 16:40:00 -0400 Assertions          \tSummary- [System: PrevIdle DeclUser kDisp]"
].join('\n');

console.log('\n== pmset\'s own record, parsed ==');
{
  const all = parsePmsetSleeps(LOG);
  ok('the display-off, then four sleep/wake events, nothing else (not Wake Requests or Assertions)', all.length === 5, all);
  ok('  the display goes off first, as the lid closes', all[0].kind === 'DISPLAY_OFF' && all[0].at === '2026-10-01T20:21:23.000Z', all[0]);
  ok('  the clamshell sleep, on battery, at its UTC time',
     all[1].kind === 'SLEEP' && all[1].why === 'Clamshell Sleep' && all[1].battery === true && all[1].at === '2026-10-01T20:21:28.000Z', all[1]);
  ok('  the dark wake that lets a run limp on', all[2].kind === 'DARKWAKE', all[2]);
  ok('  the maintenance sleep after it', all[3].kind === 'SLEEP' && all[3].why === 'Maintenance Sleep', all[3]);
  ok('  and the real wake when the lid opened', all[4].kind === 'WAKE' && all[4].at === '2026-10-01T20:32:56.000Z', all[4]);
  const win = parsePmsetSleeps(LOG, Date.parse('2026-10-01T20:21:30Z'), Date.parse('2026-10-01T20:30:00Z'));
  ok('a window keeps only its own events', win.length === 2 && win[0].kind === 'DARKWAKE', win);
  ok('a window when it stayed awake is empty', parsePmsetSleeps(LOG, Date.parse('2026-10-01T20:35:01Z'), Date.parse('2026-10-01T20:40:05Z')).length === 0);
}

console.log('\n== the cheap check: wall clock against the monotonic clock ==');
{
  const c = sleepClock();
  ok('awake, the two clocks agree', sleptMsSince(c) < 50, sleptMsSince(c));
  const faked = { wall: c.wall - 60000, mono: c.mono };     // as if 60 s of wall time passed with no monotonic time
  ok('60 s of wall time with no monotonic time reads as ~60 s asleep', Math.abs(sleptMsSince(faked) - 60000) < 200, sleptMsSince(faked));
  ok('no sleep, no description (and no pmset call)', describeSleep(c) === null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
