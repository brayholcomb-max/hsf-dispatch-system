#!/bin/bash
# One release-gate round on a FRESH local database: wipe, migrate, start the
# supervised server on 8788, seed the fake local data, run the local cutover
# (orders first — cutover.test.mjs needs them), then the gate with --fresh-db.
set -u
# THE REPOSITORY THIS SCRIPT IS IN, NOT A PATH IN SOMEBODY'S HOME (RI1, 2026-09-23).
#
# This said `cd ~/Desktop/hsf-driver-tool`. That was true when there was one checkout and false
# ever since: a round launched from a different clone migrated, seeded and GATED THE OTHER TREE,
# and the only way to notice was to read the sha in the ROUND VERDICT. It is also what stopped
# this script being the one definition of a round — the release wrapper had to keep a private copy
# with the right path in it, and CI could not use it at all.
#
# Derived from the script's own location, so it is correct in every clone and on a CI runner.
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
ROUND="${1:-1}"

# A ROUND NEEDS THE LOCAL DEV VARS. They are never committed; the release wrapper copies them in.
# CI writes them from repository secrets before calling this. Refuse rather than run a round whose
# map suites will report NOT RUN and whose verdict therefore cannot be green.
[ -f .dev.vars ] || { echo "SETUP REFUSED: .dev.vars is missing — a round without it cannot be green"; exit 1; }

# WHAT THE BROWSER SUITES READ (LC1.1). Every run syncs deploy/ from source, so a browser suite
# never tests the previous build.
mkdir -p deploy/operator
cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js \
   manifest.webmanifest business-date-client.js _headers deploy/ || exit 1
cp driver-shared.mjs driver-sync.mjs event-queue.mjs driver-location.mjs deploy/ || exit 1
cp privacy.html support.html deploy/ || exit 1
rsync -a --delete assets/ deploy/assets/ || exit 1
cp operator/index.html operator/operator.js operator/operator.css \
   operator/manifest.webmanifest operator/sw.js deploy/operator/ || exit 1
# NO STALE EVIDENCE (5.0H.83). A previous round's log or record must never be
# readable as this round's: 82's first attempt printed an old "202 PASS" summary
# over a round that had failed at setup. Delete them before anything runs.
LABEL=$(grep -o "OPERATOR_BUILD = 'Operator [^']*'" operator/operator.js | sed "s/.*Operator \([^']*\)'/\1/" | tr '.' '_')
rm -f /tmp/gate-round-$ROUND.log /tmp/gate-migrate-$ROUND.log /tmp/gate-seed-$ROUND.log /tmp/gate-cutover-$ROUND.log \
      "release/RELEASE_RESULTS_${LABEL}_round$ROUND.json" "release/RELEASE_PROGRESS_${LABEL}_round$ROUND.json"
for f in /tmp/gate-round-$ROUND.log "release/RELEASE_RESULTS_${LABEL}_round$ROUND.json"; do
  [ -e "$f" ] && { echo "SETUP REFUSED: could not remove stale $f"; exit 1; }
done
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
# PROVE IT, DO NOT ASSUME IT. A leftover server or harness browser would share
# the database this round is about to delete.
pgrep -f workerd >/dev/null && { echo "SETUP REFUSED: workerd still running"; exit 1; }
pgrep -f "pages dev" >/dev/null && { echo "SETUP REFUSED: a pages dev server is still running"; exit 1; }
ps ax -o command= | grep "hsf-chrome-" | grep -v grep >/dev/null && { echo "SETUP REFUSED: a harness Chrome is still running"; exit 1; }
rm -rf .wrangler/state/v3/d1
[ -e .wrangler/state/v3/d1 ] && { echo "SETUP REFUSED: the local database was not reset"; exit 1; }
# KEEP THE OUTPUT. A setup failure nobody can read cannot be classified.
npx --yes wrangler@4.121.0 d1 migrations apply hsf-shared-data --local > /tmp/gate-migrate-$ROUND.log 2>&1 || {
  echo "migrations failed"; grep -v -E '^\s*$' /tmp/gate-migrate-$ROUND.log | tail -15; exit 1; }
npx --yes wrangler@4.121.0 d1 migrations list hsf-shared-data --local > /tmp/gate-migrate-list-$ROUND.log 2>&1
grep -q "No migrations to apply" /tmp/gate-migrate-list-$ROUND.log || {
  echo "SETUP REFUSED: migrations did not all apply"; tail -15 /tmp/gate-migrate-list-$ROUND.log; exit 1; }
node --input-type=module -e "
import { ensureServer, isUp } from './scripts/test-server.mjs';
const st = { child: null, adopted: false, restarts: [], starts: 0 };
await ensureServer(st, 8788, 'gate round $ROUND fresh db');
console.log('server up:', await isUp(8788)); process.exit(0);" || exit 1
node scripts/dev-seed.mjs > /tmp/gate-seed-$ROUND.log 2>&1 || { echo "seed failed"; tail -5 /tmp/gate-seed-$ROUND.log; exit 1; }
node scripts/cutover.mjs --apply > /tmp/gate-cutover-$ROUND.log 2>&1 || { echo "cutover failed"; tail -5 /tmp/gate-cutover-$ROUND.log; exit 1; }
node scripts/release-gate.mjs --round "$ROUND" --fresh-db > /tmp/gate-round-$ROUND.log 2>&1
CODE=$?
echo "gate round $ROUND exit=$CODE"
grep -E "^(FAIL|NOT RUN|HARNESS FAILURE)|^suites:|ROUND VERDICT|restart" /tmp/gate-round-$ROUND.log | tail -12
exit $CODE
