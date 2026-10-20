#!/bin/bash
# ONE RELEASE-GATE ROUND, RUN AS N SHARDS SIDE BY SIDE (gate-shards-1, 2026-10-19).
#
#   bash scripts/gate-round-sharded.sh <round> <shards>          (called by gate-two-rounds.sh --shards N)
#
# The serial round (scripts/gate-round.sh) runs ~450 suites one after another, ~1 h 45 min. This runs
# the SAME round as N shard rounds at once and merges them into ONE round log and ONE round record,
# in the places and formats a serial round writes them (/tmp/gate-round-<round>.log,
# release/RELEASE_RESULTS_<label>_round<round>.json), so scripts/gate-two-rounds.sh judges a sharded
# round with exactly the checks it applies to a serial one.
#
#   1. The machine is cleared ONCE, exactly as a serial round clears it at start (every harness
#      Chrome, every pages dev, every workerd), with the same refusals.
#   2. The plan (scripts/gate-shards.mjs plan): which suites each shard runs, its port (8790+) and
#      Chrome tag. Backend + migration suites stay together, in order, in shard 1 — see
#      scripts/gate-shard-plan.mjs for every rule and why.
#   3. Each shard is a checkout of this exact commit beside this one (<this dir>-s<k>), with this
#      checkout's .dev.vars, running the unchanged scripts/gate-round.sh in shard mode: its own fresh
#      database (migrate, seed, then cutover — orders before the cutover), its own server, its own
#      browsers, its own logs. Shards start a few seconds apart so their migrations do not all land
#      at once.
#   4. When every shard has ended, the whole machine is checked for a surviving harness browser, and
#      the shards are merged (scripts/gate-shards.mjs merge): green only if every planned gate is
#      present exactly once and PASS, every shard's own round is GREEN on this sha with this plan,
#      every shard exited 0, and nothing survived.
#
# Interrupting this stops every shard; each shard's gate-round.sh then stops what it started.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
ROOT="$(pwd)"
ROUND="${1:?usage: gate-round-sharded.sh <round> <shards>}"
N="${2:?usage: gate-round-sharded.sh <round> <shards>}"
case "$N" in [2-8]) ;; *) echo "SETUP REFUSED: shards must be 2..8 (1 is scripts/gate-round.sh), got '$N'"; exit 1 ;; esac
STAGGER="${HSF_SHARD_STAGGER_SECS:-20}"
case "$STAGGER" in ''|*[!0-9]*) STAGGER=20 ;; esac
START_MS=$(node -e 'console.log(Date.now())')
SHA=$(git rev-parse HEAD)

[ -f .dev.vars ] || { echo "SETUP REFUSED: .dev.vars is missing — a round without it cannot be green"; exit 1; }
LABEL=$(grep -o "OPERATOR_BUILD = 'Operator [^']*'" operator/operator.js | sed "s/.*Operator \([^']*\)'/\1/" | tr '.' '_')
OUT="release/shards/round$ROUND"
# NO STALE EVIDENCE: nothing a previous round (serial or sharded) wrote may be read as this one's.
rm -rf "$OUT"
rm -f /tmp/gate-round-$ROUND.log /tmp/gate-round-$ROUND-s*.log /tmp/gate-shard-$ROUND-s*.txt \
      "release/RELEASE_RESULTS_${LABEL}_round$ROUND.json" "release/RELEASE_PROGRESS_${LABEL}_round$ROUND.json"
for f in /tmp/gate-round-$ROUND.log "release/RELEASE_RESULTS_${LABEL}_round$ROUND.json"; do
  [ -e "$f" ] && { echo "SETUP REFUSED: could not remove stale $f"; exit 1; }
done
mkdir -p "$OUT" || exit 1

# 1. A CLEAN MACHINE, ONCE — the same clearing and the same refusals as a serial round's start.
ps ax -o pid=,command= | grep "hsf-chrome-" | grep -v grep | awk '{print $1}' | xargs -r kill -9 2>/dev/null
pkill -f "pages dev" 2>/dev/null; sleep 2
pkill -9 -f workerd 2>/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -f workerd >/dev/null || break; sleep 1; done
pgrep -f workerd >/dev/null && { echo "SETUP REFUSED: workerd still running"; exit 1; }
pgrep -f "pages dev" >/dev/null && { echo "SETUP REFUSED: a pages dev server is still running"; exit 1; }
ps ax -o command= | grep "hsf-chrome-" | grep -v grep >/dev/null && { echo "SETUP REFUSED: a harness Chrome is still running"; exit 1; }

# 2. THE PLAN, for this tree.
PLAN="$ROOT/$OUT/plan.json"
node scripts/gate-shards.mjs plan --shards "$N" --out "$PLAN" | tee "$OUT/plan.txt" || { echo "SETUP REFUSED: no shard plan"; exit 1; }
[ -s "$PLAN" ] || { echo "SETUP REFUSED: the plan was not written"; exit 1; }

# 3. ONE CHECKOUT PER SHARD, of exactly this commit.
shard_dir() { echo "$ROOT-s$1"; }
K=1
while [ "$K" -le "$N" ]; do
  D=$(shard_dir "$K")
  if [ -e "$D" ]; then
    [ "$(git -C "$D" rev-parse HEAD 2>/dev/null)" = "$SHA" ] || { echo "SETUP REFUSED: $D exists and is not a checkout of $SHA"; exit 1; }
  else
    git worktree add --detach "$D" "$SHA" >/dev/null 2>&1 || { echo "SETUP REFUSED: could not make the shard checkout $D"; exit 1; }
  fi
  [ -z "$(git -C "$D" status --porcelain | grep -v '^??' | grep -v -E ' (tests/browser/artifacts/|release/|deploy/)')" ] \
    || { echo "SETUP REFUSED: shard checkout $D has changed source"; exit 1; }
  ( umask 077; cp .dev.vars "$D/.dev.vars" ) || exit 1
  K=$((K + 1))
done

# 4. THE SHARDS, side by side. Each is the unchanged gate-round.sh in shard mode.
PIDS=()
stop_shards() {
  echo "sharded round $ROUND interrupted by SIG$1 — stopping every shard"
  local p; for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -TERM "$p" 2>/dev/null; done
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && wait "$p" 2>/dev/null; done
  exit "$2"
}
trap 'stop_shards INT 130' INT
trap 'stop_shards TERM 143' TERM
K=1
while [ "$K" -le "$N" ]; do
  D=$(shard_dir "$K")
  PORT=$(node -e 'const p=require(process.argv[1]); console.log(p.assignment[Number(process.argv[2])-1].port)' "$PLAN" "$K") || exit 1
  echo "$(date -u +%T) shard $K/$N starting: $D, port $PORT, browsers hsf-chrome-s$K-*"
  ( cd "$D" && HSF_GATE_SHARD="$K/$N" HSF_GATE_SHARD_PLAN="$PLAN" HSF_TEST_PORT="$PORT" HSF_CHROME_TAG="s$K" \
      exec bash scripts/gate-round.sh "$ROUND" ) > "/tmp/gate-shard-$ROUND-s$K.txt" 2>&1 &
  PIDS+=("$!")
  K=$((K + 1))
  [ "$K" -le "$N" ] && sleep "$STAGGER"
done
EXITS=()
K=1
for p in "${PIDS[@]}"; do
  wait "$p"; c=$?
  EXITS+=("$c")
  echo "$(date -u +%T) shard $K/$N ended exit=$c  $(grep -E 'ROUND VERDICT' "/tmp/gate-round-$ROUND-s$K.log" 2>/dev/null | tail -1)"
  echo "$c" > "$OUT/exit-s$K"
  K=$((K + 1))
done
trap - INT TERM

# 5. NOTHING ANY SHARD STARTED IS STILL RUNNING — the whole machine, not one shard's tag.
LEAK=$(ps ax -o command= | grep -v grep | grep -o "hsf-chrome-[A-Za-z0-9-]*" | sort -u | wc -l | tr -d ' ')
if [ "$LEAK" != "0" ]; then
  echo "harness browsers alive after every shard ended: $LEAK profile(s) — reaping, and the round cannot be green"
  ps ax -o pid=,command= | grep "hsf-chrome-" | grep -v grep | awk '{print $1}' | xargs -r kill -9 2>/dev/null
fi

# 6. THE MERGE: one round log, one round record, one verdict.
ARGS=()
K=1
while [ "$K" -le "$N" ]; do
  D=$(shard_dir "$K")
  ARGS+=(--shard-record "$K=$D/release/RELEASE_RESULTS_${LABEL}_round$ROUND.json" --shard-log "$K=/tmp/gate-round-$ROUND-s$K.log" --shard-exit "$K=$OUT/exit-s$K")
  K=$((K + 1))
done
node scripts/gate-shards.mjs merge --round "$ROUND" --plan "$PLAN" --since "$START_MS" --machine-leak "$LEAK" "${ARGS[@]}" > "$OUT/merge.txt" 2>&1
CODE=$?

# Evidence beside the merged record: the plan, each shard's wrapper output, log, record, progress
# file and server logs (keys redacted, as local-qualify.sh does for a serial round).
K=1
while [ "$K" -le "$N" ]; do
  D=$(shard_dir "$K")
  cp "/tmp/gate-shard-$ROUND-s$K.txt" "/tmp/gate-round-$ROUND-s$K.log" "$OUT/" 2>/dev/null
  for x in migrate migrate-list seed cutover; do cp "/tmp/gate-$x-$ROUND-s$K.log" "$OUT/" 2>/dev/null; done
  cp "$D/release/RELEASE_RESULTS_${LABEL}_round$ROUND.json" "$OUT/RELEASE_RESULTS_${LABEL}_round$ROUND-s$K.json" 2>/dev/null
  cp "$D/release/RELEASE_PROGRESS_${LABEL}_round$ROUND.json" "$OUT/RELEASE_PROGRESS_${LABEL}_round$ROUND-s$K.json" 2>/dev/null
  for f in "$D"/release/test-server*.log "$D"/release/map-usable-server*.log "$D"/release/csp-server*.log "$D"/release/proxy-drop-*.log; do
    [ -e "$f" ] && sed -E 's/AIza[0-9A-Za-z_-]{20,}/[REDACTED]/g' "$f" > "$OUT/s$K-$(basename "$f")"
  done
  K=$((K + 1))
done

echo "gate round $ROUND exit=$CODE"
grep -E "^(FAIL|NOT RUN|HARNESS FAILURE|SHARD PROBLEM)|^suites:|^ROUND VERDICT|re-run once" /tmp/gate-round-$ROUND.log | tail -16
exit $CODE
