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

# ONE SHARD OF A SHARDED ROUND, OR THE WHOLE ROUND (gate-shards-1, 2026-10-19).
#
# Unset HSF_GATE_SHARD — every serial round, local or CI — and every value below is what this script
# always used: port 8788, /tmp/gate-round-$ROUND.log, every harness Chrome and every dev server on
# the machine cleared at round start. Nothing else in this file changes for a serial round.
#
# Set (by scripts/gate-round-sharded.sh, or one job of the sharded workflow), this checkout runs one
# shard: its own port, its own logs, and it clears ONLY what is its own — its port's server and its
# tagged browsers — because the other shards are running beside it on purpose. The machine-wide
# clearing a serial round does here, the sharded coordinator does once, before any shard starts.
SHARD="${HSF_GATE_SHARD:-}"
PORT=8788
SFX=""
CHROME_SIG="hsf-chrome-"
if [ -n "$SHARD" ]; then
  case "$SHARD" in [1-9]/[1-9]|[1-9]/[1-9][0-9]) ;; *) echo "SETUP REFUSED: HSF_GATE_SHARD must be K/N, got '$SHARD'"; exit 1 ;; esac
  case "${HSF_TEST_PORT:-}" in 879[0-8]) ;; *) echo "SETUP REFUSED: a shard needs HSF_TEST_PORT 8790-8798 (never 8788 or 8799), got '${HSF_TEST_PORT:-}'"; exit 1 ;; esac
  case "${HSF_CHROME_TAG:-}" in s[1-9]|s[1-9][0-9]) ;; *) echo "SETUP REFUSED: a shard needs HSF_CHROME_TAG s<k>, got '${HSF_CHROME_TAG:-}'"; exit 1 ;; esac
  [ "${HSF_CHROME_TAG}" = "s${SHARD%%/*}" ] || { echo "SETUP REFUSED: shard $SHARD must be tagged s${SHARD%%/*}, not $HSF_CHROME_TAG"; exit 1; }
  [ -f "${HSF_GATE_SHARD_PLAN:-}" ] || { echo "SETUP REFUSED: HSF_GATE_SHARD_PLAN is not a file: '${HSF_GATE_SHARD_PLAN:-}'"; exit 1; }
  [ -z "${HSF_GATE_ONLY:-}" ] || { echo "SETUP REFUSED: a shard is never a targeted run (HSF_GATE_ONLY is set)"; exit 1; }
  PORT="$HSF_TEST_PORT"
  SFX="-$HSF_CHROME_TAG"
  CHROME_SIG="hsf-chrome-$HSF_CHROME_TAG-"
  export HSF_TEST_PORT HSF_CHROME_TAG HSF_GATE_SHARD HSF_GATE_SHARD_PLAN
  export API="http://127.0.0.1:$PORT"
  echo "shard $SHARD of round $ROUND: port $PORT, browsers ${CHROME_SIG}*, plan $HSF_GATE_SHARD_PLAN"
fi

# MACHINE SNAPSHOT (gate-fixture-reliability, 2026-09-30). Diagnostic only: one line at the start of
# the round and one if SETUP fails before the gate itself runs (release-gate.mjs records its own
# samples into the round record from there on). Guarded so a missing tool prints "?" and never
# fails the round; Linux reads /proc.
machine_line() {
  local p l m s
  p=$( (pmset -g batt 2>/dev/null | head -1 | sed -n "s/.*drawing from '\([^']*\)'.*/\1/p") )
  [ -z "$p" ] && [ -d /sys/class/power_supply ] && p="linux"
  l=$( (sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1, $2, $3}') || true )
  [ -z "$l" ] && [ -r /proc/loadavg ] && l=$(cut -d' ' -f1-3 /proc/loadavg)
  m=$( (memory_pressure 2>/dev/null | awk -F': ' '/free percentage/{print $2}') || true )
  [ -z "$m" ] && [ -r /proc/meminfo ] && m=$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if (t) printf "%d%%", a*100/t}' /proc/meminfo)
  s=$( (sysctl -n vm.swapusage 2>/dev/null | awk '{print $6}') || true )
  [ -z "$s" ] && [ -r /proc/meminfo ] && s=$(awk '/^SwapTotal:/{t=$2} /^SwapFree:/{f=$2} END{printf "%dM", (t-f)/1024}' /proc/meminfo)
  echo "machine ($1): power ${p:-?} | load ${l:-?} | memory free ${m:-?} | swap used ${s:-?}"
}
machine_line "round $ROUND start"
GATE_STARTED=0

# THE ROUND STOPS WHAT THE ROUND STARTED (gate-fixture-reliability, 2026-09-30).
#
# The dev server is detached into its own process group (scripts/test-server.mjs) so a dying suite
# cannot take it down, and the gate ADOPTS the one started below rather than owning it. Nothing
# stopped it when the round ended: every round, pass or fail, left wrangler + workerd listening on
# 8788, and an interrupted round also left the gate and its running suite behind.
#
# Ownership, not patterns. test-server.mjs appends the process-group id of every server it starts
# to $HSF_ROUND_SERVER_PIDS, which only this round exports; the gate itself runs as this shell's
# child, so it and its suites are this shell's descendants. On EXIT, INT and TERM the round stops
# exactly those: its descendants, then the recorded server groups (TERM, then KILL after a bounded
# wait), and then waits for 8788 to stop listening. No pattern is matched here — the only pkill in
# this script is still the one at round START, unchanged. ERR is trapped too, but only to note the
# line: under `set -u` without `-e` a failing command does not end the round, and stopping the
# server mid-round on, say, a grep that found nothing would break the round it is protecting. EXIT
# runs on every way this shell ends except SIGKILL, which no trap can catch.
ROUND_STATE=$(mktemp -d "${TMPDIR:-/tmp}/hsf-gate-round-$ROUND.XXXXXX") || exit 1
export HSF_ROUND_SERVER_PIDS="$ROUND_STATE/server-pgids"
: > "$HSF_ROUND_SERVER_PIDS"
GATE_PID=""
CLEANED=0
LAST_ERR=""
descendants() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do descendants "$c"; echo "$c"; done
}
port_listeners() { lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | tr '\n' ' '; }
cleanup_round() {
  [ "$CLEANED" = 1 ] && return 0
  CLEANED=1
  local kids groups g n=0 i
  kids=$(descendants $$ | tr '\n' ' ')
  groups=$(sort -u "$HSF_ROUND_SERVER_PIDS" 2>/dev/null | tr '\n' ' ')
  [ -n "${kids// /}" ] && kill -TERM $kids 2>/dev/null
  for g in $groups; do kill -TERM -- "-$g" 2>/dev/null && n=$((n + 1)); done
  for i in 1 2 3 4 5 6 7 8 9 10; do
    local alive=0
    for g in $groups; do kill -0 -- "-$g" 2>/dev/null && alive=1; done
    [ "$alive" = 0 ] && break
    sleep 1
  done
  for g in $groups; do kill -0 -- "-$g" 2>/dev/null && kill -KILL -- "-$g" 2>/dev/null; done
  [ -n "${kids// /}" ] && kill -KILL $kids 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ -z "$(port_listeners)" ] && break; sleep 1; done
  local still; still=$(port_listeners)
  if [ -z "$still" ]; then
    echo "round $ROUND cleanup: stopped $n server group(s) this round started; port $PORT free"
  else
    echo "round $ROUND cleanup: WARNING port $PORT still listening (pid $still) — not started by this round, left alone"
  fi
  rm -rf "$ROUND_STATE"
}
on_exit() {
  local rc=$1
  [ "$GATE_STARTED" = 0 ] && [ "$rc" != 0 ] && machine_line "round $ROUND setup exit $rc${LAST_ERR:+ (last failing line $LAST_ERR)}"
  cleanup_round
}
on_signal() {
  echo "round $ROUND interrupted by SIG$1 — stopping what this round started"
  machine_line "round $ROUND interrupted"
  cleanup_round
  exit "$2"
}
trap 'on_exit $?' EXIT
trap 'on_signal INT 130' INT
trap 'on_signal TERM 143' TERM
trap 'LAST_ERR=$LINENO' ERR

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
# A shard's own logs carry its tag (gate-shards-1); the line above is the serial round's, unchanged.
[ -n "$SFX" ] && rm -f /tmp/gate-round-$ROUND$SFX.log /tmp/gate-migrate-$ROUND$SFX.log /tmp/gate-seed-$ROUND$SFX.log /tmp/gate-cutover-$ROUND$SFX.log
for f in /tmp/gate-round-$ROUND$SFX.log "release/RELEASE_RESULTS_${LABEL}_round$ROUND.json"; do
  [ -e "$f" ] && { echo "SETUP REFUSED: could not remove stale $f"; exit 1; }
done
# A CLEAN MACHINE. Hours of visual captures leave headless Chromes and adopted
# dev servers behind; a round that starts with 89 MB free watches wrangler die
# five times and blames the code.
# ONLY WHAT THE TESTS STARTED (5.0H.65). This was `pkill -f remote-debugging-port`,
# which matches ANY Chrome running a debugger — including the owner's own browser
# if they ever open one that way. The harness gives its browsers a `hsf-chrome-`
# temp profile and nothing else on the machine does, so that is the signature.
if [ -z "$SHARD" ]; then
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
else
# A SHARD CLEARS ONLY WHAT IS ITS OWN: browsers with its tag, the server on its port (wrangler by its
# command line, workerd by the sockets it holds — the app port and its inspector port, PORT+1000).
# The other shards' servers and browsers are running beside it on purpose.
ps ax -o pid=,command= | grep "$CHROME_SIG" | grep -v grep | awk '{print $1}' | xargs -r kill -9 2>/dev/null
pkill -f "pages dev --port $PORT" 2>/dev/null; sleep 2
for p in "$PORT" "$((PORT + 1000))"; do lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null | xargs -r kill -9 2>/dev/null; done
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -z "$(port_listeners)" ] && break; sleep 1; done
# PROVE IT, DO NOT ASSUME IT, for what this shard owns.
[ -n "$(port_listeners)" ] && { echo "SETUP REFUSED: port $PORT is still listening"; exit 1; }
pgrep -f "pages dev --port $PORT" >/dev/null && { echo "SETUP REFUSED: a pages dev server on $PORT is still running"; exit 1; }
ps ax -o command= | grep "$CHROME_SIG" | grep -v grep >/dev/null && { echo "SETUP REFUSED: a $CHROME_SIG harness Chrome is still running"; exit 1; }
fi
rm -rf .wrangler/state/v3/d1
[ -e .wrangler/state/v3/d1 ] && { echo "SETUP REFUSED: the local database was not reset"; exit 1; }
# KEEP THE OUTPUT. A setup failure nobody can read cannot be classified.
npx --yes wrangler@4.121.0 d1 migrations apply hsf-shared-data --local > /tmp/gate-migrate-$ROUND$SFX.log 2>&1 || {
  echo "migrations failed"; grep -v -E '^\s*$' /tmp/gate-migrate-$ROUND$SFX.log | tail -15; exit 1; }
npx --yes wrangler@4.121.0 d1 migrations list hsf-shared-data --local > /tmp/gate-migrate-list-$ROUND$SFX.log 2>&1
grep -q "No migrations to apply" /tmp/gate-migrate-list-$ROUND$SFX.log || {
  echo "SETUP REFUSED: migrations did not all apply"; tail -15 /tmp/gate-migrate-list-$ROUND$SFX.log; exit 1; }
node --input-type=module -e "
import { ensureServer, isUp } from './scripts/test-server.mjs';
const st = { child: null, adopted: false, restarts: [], starts: 0 };
await ensureServer(st, $PORT, 'gate round $ROUND fresh db');
console.log('server up:', await isUp($PORT)); process.exit(0);" || exit 1
node scripts/dev-seed.mjs > /tmp/gate-seed-$ROUND$SFX.log 2>&1 || { echo "seed failed"; tail -5 /tmp/gate-seed-$ROUND$SFX.log; exit 1; }
node scripts/cutover.mjs --apply > /tmp/gate-cutover-$ROUND$SFX.log 2>&1 || { echo "cutover failed"; tail -5 /tmp/gate-cutover-$ROUND$SFX.log; exit 1; }
GATE_STARTED=1
# In the background and waited on: bash runs a trap only after a FOREGROUND child returns, so a
# foreground gate would hold off INT/TERM until the whole round had finished.
node scripts/release-gate.mjs --round "$ROUND" --fresh-db > /tmp/gate-round-$ROUND$SFX.log 2>&1 &
GATE_PID=$!
wait "$GATE_PID"
CODE=$?
echo "gate round $ROUND${SHARD:+ shard $SHARD} exit=$CODE"
grep -E "^(FAIL|NOT RUN|HARNESS FAILURE)|^suites:|ROUND VERDICT|restart" /tmp/gate-round-$ROUND$SFX.log | tail -12
exit $CODE
