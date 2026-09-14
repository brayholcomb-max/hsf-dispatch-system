#!/bin/bash
# One release-gate round on a FRESH local database: wipe, migrate, start the
# supervised server on 8788, seed the fake local data, run the local cutover
# (orders first — cutover.test.mjs needs them), then the gate with --fresh-db.
set -u
cd ~/Desktop/hsf-driver-tool || exit 1
ROUND="${1:-1}"
# A CLEAN MACHINE. Hours of visual captures leave headless Chromes and adopted
# dev servers behind; a round that starts with 89 MB free watches wrangler die
# five times and blames the code.
# ONLY WHAT THE TESTS STARTED (5.0H.65). This was `pkill -f remote-debugging-port`,
# which matches ANY Chrome running a debugger — including the owner's own browser
# if they ever open one that way. The harness gives its browsers a `hsf-chrome-`
# temp profile and nothing else on the machine does, so that is the signature.
ps ax -o pid=,command= | grep "hsf-chrome-" | grep -v grep | awk '{print $1}' | xargs -r kill -9 2>/dev/null
pkill -f "pages dev" 2>/dev/null; sleep 2
pkill -9 -f workerd 2>/dev/null
# WAIT UNTIL IT IS ACTUALLY GONE (5.0H.82). A fixed one-second sleep let the
# database wipe and the migration race a workerd still releasing the SQLite file;
# 82 round 1 failed at "migrations failed" with the output thrown away.
for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -f workerd >/dev/null || break; sleep 1; done
rm -rf .wrangler/state/v3/d1
# KEEP THE OUTPUT. A setup failure nobody can read cannot be classified.
npx --yes wrangler@4.121.0 d1 migrations apply hsf-shared-data --local > /tmp/gate-migrate-$ROUND.log 2>&1 || {
  echo "migrations failed"; grep -v -E '^\s*$' /tmp/gate-migrate-$ROUND.log | tail -15; exit 1; }
node --input-type=module -e "
import { ensureServer, isUp } from './scripts/test-server.mjs';
const st = { child: null, adopted: false, restarts: [], starts: 0 };
await ensureServer(st, 8788, 'gate round $ROUND fresh db');
console.log('server up:', await isUp(8788)); process.exit(0);" || exit 1
node scripts/dev-seed.mjs > /tmp/gate-seed-$ROUND.log 2>&1 || { echo "seed failed"; tail -5 /tmp/gate-seed-$ROUND.log; exit 1; }
node scripts/cutover.mjs --apply > /tmp/gate-cutover-$ROUND.log 2>&1 || { echo "cutover failed"; tail -5 /tmp/gate-cutover-$ROUND.log; exit 1; }
node scripts/release-gate.mjs --round "$ROUND" --fresh-db > /tmp/gate-round-$ROUND.log 2>&1
echo "gate round $ROUND exit=$?"
grep -E "^(FAIL|NOT RUN)|PASSED [0-9]+ +FAILED|ROUND|restart" /tmp/gate-round-$ROUND.log | tail -8
